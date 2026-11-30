import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { requestAppointment } from "@/lib/appointments/booking";
import { confirmAppointment } from "@/lib/appointments/lifecycle";
import { TEST_NOTIFICATION_SETTINGS } from "@/lib/notifications/constants";
import { createStaticConsentReader } from "@/lib/notifications/consent";
import { processNotificationBatch } from "@/lib/notifications/dispatcher";
import { createRecordingEmailSender } from "@/lib/notifications/email-adapter";
import { getNotificationOverview } from "@/lib/notifications/overview";
import { enqueueDueReminders } from "@/lib/notifications/reminders";
import { createTestWhatsAppService } from "@/lib/notifications/whatsapp";
import { seedTestPracticeConfiguration } from "@/lib/appointments/seed";
import { activateTestPatient } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import { seedIdentityCatalog } from "@/lib/identity/catalog";
import { loadIdentityConfig } from "@/lib/identity/config";
import type { IdentityContext } from "@/lib/identity/context";
import { generateUuid } from "@/lib/identity/crypto";
import { applyIdentityMigrationSql, practiceSchema, type IdentityDb } from "@/lib/identity/db";
import { assertDestructiveTestTarget, resolveDestructiveTestTarget } from "@/lib/identity/destructive-test-guard";
import { createMemoryEmailService } from "@/lib/identity/email-service";
import { createOtpService, createTestOtpProvider } from "@/lib/identity/otp";
import { loadPrincipal } from "@/lib/identity/principal";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { createMemoryRateLimiter } from "@/lib/identity/rate-limit";
import { createSession, readSession } from "@/lib/identity/sessions";
import { TEST_MFA_KEY, TEST_SESSION_SECRET, type IdentityTestWorld } from "@/lib/identity/test-harness";
import { generateTestPassword } from "@/lib/testing/credentials";

// Destructive test: runs only against a validated disposable database (throws otherwise).
const { url, enabled } = resolveDestructiveTestTarget();
const at = (day: number, hour: number) => zonedCivilToUtc({ year: 2026, month: 8, day, hour, minute: 0, second: 0 });

describe("appointment notifications on real PostgreSQL (reminder planning, concurrency, delivery, visibility)", { skip: !enabled }, () => {
  let admin: ReturnType<typeof postgres>;
  let sqlA: ReturnType<typeof postgres>;
  let sqlB: ReturnType<typeof postgres>;
  let ctx: IdentityContext;
  let ctxA: IdentityContext;
  let ctxB: IdentityContext;
  let shared: { email: ReturnType<typeof createMemoryEmailService>; otpProvider: ReturnType<typeof createTestOtpProvider>; base: Omit<IdentityContext, "otp"> };

  before(async () => {
    if (!url) return;
    admin = postgres(url, { max: 1, prepare: false });
    assertDestructiveTestTarget(url);
    await admin.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    await applyIdentityMigrationSql((statement) => admin.unsafe(statement));
    const db = drizzle(admin, { schema: practiceSchema }) as IdentityDb;
    const nowMs = Date.UTC(2026, 7, 14, 9, 0, 0);
    const config = loadIdentityConfig({
      nodeEnv: "test",
      sessionSecret: TEST_SESSION_SECRET,
      mfaEncryptionKey: TEST_MFA_KEY,
      otpProvider: "test",
      appBaseUrl: "http://localhost:3000",
      registrationEnabled: true,
      identityProvisionEnabled: true,
      databaseUrl: url,
    });
    await seedIdentityCatalog(db, new Date(nowMs));
    const email = createMemoryEmailService();
    const otpProvider = createTestOtpProvider();
    const base = { db, config, now: () => new Date(nowMs), email, rateLimit: createMemoryRateLimiter() };
    ctx = { ...base, otp: createOtpService(base, otpProvider) };
    sqlA = postgres(url, { max: 2, prepare: false });
    sqlB = postgres(url, { max: 2, prepare: false });
    ctxA = { ...ctx, db: drizzle(sqlA, { schema: practiceSchema }) as IdentityDb };
    ctxB = { ...ctx, db: drizzle(sqlB, { schema: practiceSchema }) as IdentityDb };
    shared = { email, otpProvider, base };
  });

  after(async () => {
    await sqlA?.end({ timeout: 5 });
    await sqlB?.end({ timeout: 5 });
    await admin?.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;").catch(() => undefined);
    await admin?.end({ timeout: 5 });
  });

  it("[TC-NTF-008] two connections planning the same reminder create one; the message is delivered once; the overview reads on the real driver", async () => {
    const created = await provisionPrivilegedUser(ctx, { role: "PSYCHOLOGIST", email: "ntf-psy@example.test", password: generateTestPassword("ntf-psychologist"), displayName: "Notification Test Psychologist" });
    if (!created.ok) throw new Error("psychologist_provision_failed");
    const seeded = await seedTestPracticeConfiguration(ctx.db, created.userId, ctx.now());
    const session = await createSession(ctx, { userId: created.userId, roles: ["PSYCHOLOGIST"], ip: "203.0.113.10", mfaCompleted: true });
    const loaded = await readSession(ctx, session.token);
    if (!loaded) throw new Error("session_missing");
    const principal = await loadPrincipal(ctx, loaded);
    const base = { ...shared.base, rateLimit: createMemoryRateLimiter() };
    const world: IdentityTestWorld = { ctx: { ...base, otp: createOtpService(base, shared.otpProvider) }, email: shared.email, otpProvider: shared.otpProvider, advanceMs() {}, async close() {} };
    const patient = await activateTestPatient(world, "ntf-pg@example.test", "9876550001", { displayName: "Ntf Patient" });
    const booked = await requestAppointment(ctx, { principal: patient.principal, ipAddress: "203.0.113.60", appointmentTypePublicId: seeded.appointmentTypePublicId, requestedStart: at(17, 10).toISOString(), idempotencyKey: generateUuid() });
    assert.equal(booked.ok, true);
    if (!booked.ok) return;
    const [row] = await admin`select version from appointments where public_id = ${booked.appointment.publicId}`;
    const confirmed = await confirmAppointment(ctxA, { principal, ipAddress: "203.0.113.70", publicId: booked.appointment.publicId, expectedVersion: Number(row.version) });
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed));

    const planned = await Promise.all([
      enqueueDueReminders(ctxA, { windowHours: 24 * 5 }),
      enqueueDueReminders(ctxB, { windowHours: 24 * 5 }),
      enqueueDueReminders(ctxA, { windowHours: 24 * 5 }),
    ]);
    assert.equal(planned.reduce((n, p) => n + p.planned, 0), 1, "exactly one reminder is planned across racing connections");
    assert.equal((await admin`select count(*)::int as n from appointment_notification_outbox where event_key = 'AppointmentReminder'`)[0].n, 1);

    const email = createRecordingEmailSender();
    const deps = (db: IdentityDb) => ({ db, now: ctx.now, email, whatsapp: createTestWhatsAppService(), consent: createStaticConsentReader(false), settings: { ...TEST_NOTIFICATION_SETTINGS, backoffMs: [0, 0, 0, 0, 0] }, nodeEnv: "test", auditCtx: ctx, whatsappDispatchEnabled: false });
    await Promise.all([processNotificationBatch(deps(ctxA.db)), processNotificationBatch(deps(ctxB.db))]);
    await processNotificationBatch(deps(ctxA.db));
    const toPatient = email.sent.filter((m) => m.to === "ntf-pg@example.test");
    assert.equal(toPatient.filter((m) => /gentle reminder/.test(m.text)).length, 1, "the reminder was delivered once");
    assert.equal(toPatient.filter((m) => /has been confirmed/.test(m.text)).length, 1, "the confirmation was delivered once");
    assert.equal(toPatient.filter((m) => /has been recorded/.test(m.text)).length, 1);
    const overview = await getNotificationOverview(ctxB, principal);
    assert.ok(overview.ok && (overview.counts.SENT ?? 0) >= 3 && overview.attention.length === 0);
    assert.doesNotMatch(JSON.stringify(overview), /@example\.test|Ntf Patient/);
  });
});
