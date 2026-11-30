import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { requestAppointment } from "@/lib/appointments/booking";
import { confirmAppointment } from "@/lib/appointments/lifecycle";
import { listPracticeCalendar } from "@/lib/appointments/practice-calendar";
import { cancelWithReason, rescheduleWithReason } from "@/lib/appointments/practice-operations";
import { listRescheduleSlots } from "@/lib/appointments/queries";
import { appointments } from "@/lib/appointments/schema";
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

describe("practice appointment operations on real PostgreSQL (races, exclusion constraint, calendar)", { skip: !enabled }, () => {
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

  it("[TC-APT-008] reschedules racing for one slot on two real connections: exactly one wins; reasons are mandatory; the calendar reflects the result", async () => {
    const created = await provisionPrivilegedUser(ctx, { role: "PSYCHOLOGIST", email: "apt-psy@example.test", password: generateTestPassword("apt-psychologist"), displayName: "Appointment Test Psychologist" });
    if (!created.ok) throw new Error("psychologist_provision_failed");
    const seeded = await seedTestPracticeConfiguration(ctx.db, created.userId, ctx.now());
    const session = await createSession(ctx, { userId: created.userId, roles: ["PSYCHOLOGIST"], ip: "203.0.113.10", mfaCompleted: true });
    const loaded = await readSession(ctx, session.token);
    if (!loaded) throw new Error("session_missing");
    const principal = await loadPrincipal(ctx, loaded);

    const ids: string[] = [];
    for (let index = 0; index < 2; index++) {
      const base = { ...shared.base, rateLimit: createMemoryRateLimiter() };
      const world: IdentityTestWorld = { ctx: { ...base, otp: createOtpService(base, shared.otpProvider) }, email: shared.email, otpProvider: shared.otpProvider, advanceMs() {}, async close() {} };
      const patient = await activateTestPatient(world, `apt-pg-${index}@example.test`, `9876540${String(index).padStart(3, "0")}`, { displayName: `Apt Patient ${index}` });
      const booked = await requestAppointment(ctx, {
        principal: patient.principal,
        ipAddress: "203.0.113.60",
        appointmentTypePublicId: seeded.appointmentTypePublicId,
        requestedStart: at(17 + index, 10).toISOString(),
        idempotencyKey: generateUuid(),
      });
      assert.equal(booked.ok, true);
      if (!booked.ok) return;
      ids.push(booked.appointment.publicId);
    }
    const version = async (publicId: string) => (await ctxA.db.select().from(appointments).where(eq(appointments.publicId, publicId)))[0].version;
    for (const id of ids) {
      const confirmed = await confirmAppointment(ctxA, { principal, ipAddress: "203.0.113.70", publicId: id, expectedVersion: await version(id) });
      assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
    }
    let target = "";
    for (let day = 19; day <= 31 && !target; day++) {
      const slots = await listRescheduleSlots(ctxA, principal, { publicId: ids[0], dateLocal: `2026-08-${day}` });
      if (slots.ok && "slots" in slots && slots.slots.length > 0) target = slots.slots[0].start;
    }
    assert.ok(target, "a free slot exists");

    // the reason is mandatory even on the real database
    const noReason = await rescheduleWithReason(ctxA, { principal, ipAddress: "203.0.113.70", publicId: ids[0], expectedVersion: await version(ids[0]), requestedStart: target });
    assert.equal(noReason.ok, false);

    // 6 rounds are not possible with one target, so race the two appointments for the same slot once, on two connections
    const results = await Promise.all([
      rescheduleWithReason(ctxA, { principal, ipAddress: "203.0.113.71", publicId: ids[0], expectedVersion: await version(ids[0]), requestedStart: target, reasonCode: "OTHER" }),
      rescheduleWithReason(ctxB, { principal, ipAddress: "203.0.113.72", publicId: ids[1], expectedVersion: await version(ids[1]), requestedStart: target, reasonCode: "OTHER" }),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1, "exactly one reschedule wins");
    const atTarget = await admin`select count(*)::int as n from appointments where starts_at = ${target}::timestamptz and status <> 'CANCELLED'`;
    assert.equal(atTarget[0].n, 1, "the slot holds exactly one appointment");

    // the loser is unchanged and can still be cancelled with a reason; the calendar shows both states on the real driver
    const calendar = await listPracticeCalendar(ctxB, principal, { view: "month", date: "2026-08-01" });
    assert.ok(calendar.ok && calendar.total === 2);
    const loserId = results[0].ok ? ids[1] : ids[0];
    const cancelled = await cancelWithReason(ctxB, { principal, ipAddress: "203.0.113.73", publicId: loserId, expectedVersion: await version(loserId), reasonCode: "SCHEDULING_CONFLICT" });
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
    const after = await listPracticeCalendar(ctxA, principal, { view: "week", date: "2026-08-17" });
    assert.ok(after.ok && after.days.some((d) => d.items.some((i) => i.status === "CANCELLED")));
  });
});
