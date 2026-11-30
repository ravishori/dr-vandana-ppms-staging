import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { requestAppointment } from "@/lib/appointments/booking";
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
import { sessions, users } from "@/lib/identity/schema";
import { createSession, readSession } from "@/lib/identity/sessions";
import { TEST_MFA_KEY, TEST_SESSION_SECRET, type IdentityTestWorld } from "@/lib/identity/test-harness";
import { changePatientStatus, getPatientProfile, listPatientDirectory, updatePatientProfile } from "@/lib/practice/patient-management";
import { generateTestPassword } from "@/lib/testing/credentials";

// Destructive test: runs only against a validated disposable database (throws otherwise).
const { url, enabled } = resolveDestructiveTestTarget();
const at = (day: number, hour: number) => zonedCivilToUtc({ year: 2026, month: 8, day, hour, minute: 0, second: 0 });

describe("patient management on real PostgreSQL (driver parameter binding, aggregates, concurrency)", { skip: !enabled }, () => {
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

  it("[TC-PAT-014] directory, search, filters, profile, edit, status change and concurrent edits work on the real driver", async () => {
    const created = await provisionPrivilegedUser(ctx, {
      role: "PSYCHOLOGIST",
      email: "pat-psy@example.test",
      password: generateTestPassword("pat-psychologist"),
      displayName: "Patient Test Psychologist",
    });
    if (!created.ok) throw new Error("psychologist_provision_failed");
    const seeded = await seedTestPracticeConfiguration(ctx.db, created.userId, ctx.now());
    const session = await createSession(ctx, { userId: created.userId, roles: ["PSYCHOLOGIST"], ip: "203.0.113.10", mfaCompleted: true });
    const loaded = await readSession(ctx, session.token);
    if (!loaded) throw new Error("session_missing");
    const principal = await loadPrincipal(ctx, loaded);

    const patients = [];
    for (let index = 0; index < 3; index++) {
      const base = { ...shared.base, rateLimit: createMemoryRateLimiter() };
      const world: IdentityTestWorld = { ctx: { ...base, otp: createOtpService(base, shared.otpProvider) }, email: shared.email, otpProvider: shared.otpProvider, advanceMs() {}, async close() {} };
      const patient = await activateTestPatient(world, `pat-pg-${index}@example.test`, `9876520${String(index).padStart(3, "0")}`, { displayName: `Pg Patient ${index}` });
      const booked = await requestAppointment(ctx, {
        principal: patient.principal,
        ipAddress: "203.0.113.60",
        appointmentTypePublicId: seeded.appointmentTypePublicId,
        requestedStart: at(17 + index, 10).toISOString(),
        idempotencyKey: generateUuid(),
      });
      assert.equal(booked.ok, true);
      const [row] = await admin`select public_id from users where id = ${patient.userId}`;
      patients.push({ ...patient, publicId: row.public_id as string });
    }

    // directory: real aggregates, a Date bound inside raw SQL, wildcard-safe search, filters
    const all = await listPatientDirectory(ctxA, principal, {});
    assert.equal(all.ok && all.total, 3);
    assert.ok(all.ok && all.items.every((item) => item.appointmentCount === 1 && item.nextAppointmentAt && item.lastAppointmentAt));
    assert.equal((await listPatientDirectory(ctxA, principal, { q: "pg patient 1" })).ok, true);
    const found = await listPatientDirectory(ctxA, principal, { q: "Pg Patient 1" });
    assert.deepEqual(found.ok && found.items.map((item) => item.publicId), [patients[1].publicId]);
    assert.equal((await listPatientDirectory(ctxA, principal, { q: "%" })).ok && (await listPatientDirectory(ctxA, principal, { q: "%" }) as { total: number }).total, 0);
    assert.equal((await listPatientDirectory(ctxA, principal, { upcoming: true }) as { total: number }).total, 3);
    assert.equal((await listPatientDirectory(ctxA, principal, { status: "SUSPENDED" }) as { total: number }).total, 0);

    // profile with history and counts
    const profile = await getPatientProfile(ctxA, principal, patients[0].publicId);
    assert.ok(profile.ok);
    if (!profile.ok) return;
    assert.equal(profile.history.length, 1);
    assert.equal(profile.upcomingOpenCount, 1);

    // edit: saved, audited, and a stale token is refused
    const saved = await updatePatientProfile(ctxA, principal, patients[0].publicId, { displayName: "Pg Edited", dateOfBirth: "1990-01-02", expectedUpdatedAt: profile.profileUpdatedAt });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const stale = await updatePatientProfile(ctxA, principal, patients[0].publicId, { displayName: "Pg Edited Again", expectedUpdatedAt: profile.profileUpdatedAt });
    assert.deepEqual(stale.ok ? null : stale.code, "STALE");
    assert.equal((await admin`select count(*)::int as n from audit_logs where action = 'PATIENT_PROFILE_UPDATED' and target_id = ${patients[0].publicId}`)[0].n, 1);

    // two real connections racing the same edit: exactly one wins
    const fresh = await getPatientProfile(ctxA, principal, patients[1].publicId);
    if (!fresh.ok) throw new Error("fresh");
    const raced = await Promise.all([
      updatePatientProfile(ctxA, principal, patients[1].publicId, { displayName: "Race A", expectedUpdatedAt: fresh.profileUpdatedAt }),
      updatePatientProfile(ctxB, principal, patients[1].publicId, { displayName: "Race B", expectedUpdatedAt: fresh.profileUpdatedAt }),
    ]);
    assert.equal(raced.filter((result) => result.ok).length, 1);

    // status: conflict, acknowledgement, session revocation, audit
    const target = patients[2];
    const view = await getPatientProfile(ctxA, principal, target.publicId);
    if (!view.ok) throw new Error("view");
    const warn = await changePatientStatus(ctxA, principal, target.publicId, { to: "SUSPENDED", reason: "OTHER", expectedUpdatedAt: view.statusUpdatedAt });
    assert.deepEqual(warn.ok ? null : warn.code, "UPCOMING_APPOINTMENTS");
    const done = await changePatientStatus(ctxA, principal, target.publicId, { to: "SUSPENDED", reason: "OTHER", acknowledgeUpcoming: true, expectedUpdatedAt: view.statusUpdatedAt });
    assert.equal(done.ok, true, JSON.stringify(done));
    const [row] = await ctxA.db.select({ status: users.status }).from(users).where(eq(users.id, target.userId));
    assert.equal(row.status, "SUSPENDED");
    const live = await ctxA.db.select().from(sessions).where(eq(sessions.userId, target.userId));
    assert.ok(live.every((s) => s.revokedAt !== null));
    assert.equal((await admin`select count(*)::int as n from audit_logs where action = 'PATIENT_STATUS_CHANGED' and target_id = ${target.publicId}`)[0].n, 1);
    // another psychologist sees none of these patients
    const other = await provisionPrivilegedUser(ctx, { role: "PSYCHOLOGIST", email: "pat-psy2@example.test", password: generateTestPassword("pat-psychologist-2"), displayName: "Other" });
    if (!other.ok) throw new Error("other");
    const otherSession = await readSession(ctx, (await createSession(ctx, { userId: other.userId, roles: ["PSYCHOLOGIST"], ip: "203.0.113.10", mfaCompleted: true })).token);
    const otherPrincipal = await loadPrincipal(ctx, otherSession!);
    assert.equal((await listPatientDirectory(ctxA, otherPrincipal, {}) as { total: number }).total, 0);
    assert.deepEqual((await getPatientProfile(ctxA, otherPrincipal, patients[0].publicId) as { code?: string }).code, "NOT_FOUND");
  });
});
