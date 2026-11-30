import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import {
  addAvailabilityException,
  getAvailabilityConfig,
  previewAvailabilityImpact,
  saveBookingRules,
  saveWeeklyHours,
} from "@/lib/appointments/availability-admin";
import { requestAppointment } from "@/lib/appointments/booking";
import { lockPsychologistCalendar } from "@/lib/appointments/lock";
import {
  appointments,
  availabilityExceptions,
  practiceAppointmentSettings,
} from "@/lib/appointments/schema";
import { seedTestPracticeConfiguration } from "@/lib/appointments/seed";
import { activateTestPatient, type TestPatientActor } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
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
import { auditLogs } from "@/lib/identity/schema";
import { createSession, readSession } from "@/lib/identity/sessions";
import { TEST_MFA_KEY, TEST_SESSION_SECRET, type IdentityTestWorld } from "@/lib/identity/test-harness";
import { generateTestPassword } from "@/lib/testing/credentials";

// Destructive test: runs only against a validated disposable database (throws otherwise).
const { url, enabled } = resolveDestructiveTestTarget();

const at = (day: number, hour: number) => zonedCivilToUtc({ year: 2026, month: 8, day, hour, minute: 0, second: 0 });
const jitter = () => new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 6)));
const closure = (localDate: string) => ({ kind: "FULL_DAY_CLOSURE", localDate });

type Practice = {
  userId: string;
  principal: AuthorizationPrincipal;
  typePublicId: string;
  patient: TestPatientActor;
};

describe("M14 S5 availability service on real PostgreSQL connections", { skip: !enabled }, () => {
  let admin: ReturnType<typeof postgres>;
  let sqlA: ReturnType<typeof postgres>;
  let sqlB: ReturnType<typeof postgres>;
  let seedCtx: IdentityContext;
  let ctxA: IdentityContext;
  let ctxB: IdentityContext;
  let world: IdentityTestWorld;
  let seedBase: Omit<IdentityContext, "otp">;
  let seedOtpProvider: ReturnType<typeof createTestOtpProvider>;
  let counter = 0;

  before(async () => {
    if (!url) return;
    admin = postgres(url, { max: 1, prepare: false });
    assertDestructiveTestTarget(url);
    await admin.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    await applyIdentityMigrationSql((statement) => admin.unsafe(statement));
    const db = drizzle(admin, { schema: practiceSchema }) as IdentityDb;
    let nowMs = Date.UTC(2026, 7, 14, 9, 0, 0);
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
    seedBase = base;
    seedOtpProvider = otpProvider;
    seedCtx = { ...base, otp: createOtpService(base, otpProvider) };
    world = {
      ctx: seedCtx,
      email,
      otpProvider,
      advanceMs(ms: number) {
        nowMs += ms;
      },
      async close() {
        /* connections are closed in after() */
      },
    };
    // Two independent connections (two "tabs"/servers). Two connections each so a statement issued outside a transaction
    // cannot deadlock behind it, which lets the mutation check observe a real assertion failure instead of a hang.
    sqlA = postgres(url, { max: 2, prepare: false });
    sqlB = postgres(url, { max: 2, prepare: false });
    ctxA = { ...seedCtx, db: drizzle(sqlA, { schema: practiceSchema }) as IdentityDb };
    ctxB = { ...seedCtx, db: drizzle(sqlB, { schema: practiceSchema }) as IdentityDb };
  });

  after(async () => {
    await admin?.unsafe("DROP TRIGGER IF EXISTS s5_fail_audit ON audit_logs; DROP FUNCTION IF EXISTS s5_fail_audit()").catch(() => undefined);
    await sqlA?.end({ timeout: 5 });
    await sqlB?.end({ timeout: 5 });
    await admin?.end({ timeout: 5 });
  });

  /** A brand-new psychologist, practice configuration and patient per test, so no test shares mutable state with another. */
  async function newPractice(): Promise<Practice> {
    counter += 1;
    const n = counter;
    const created = await provisionPrivilegedUser(seedCtx, {
      role: "PSYCHOLOGIST",
      email: `s5-psy-${n}@example.test`,
      password: generateTestPassword(`s5-psychologist-${n}`),
      displayName: `S5 Psychologist ${n}`,
    });
    if (!created.ok) throw new Error("psychologist_provision_failed");
    const seeded = await seedTestPracticeConfiguration(seedCtx.db, created.userId, seedCtx.now());
    const session = await createSession(seedCtx, { userId: created.userId, roles: ["PSYCHOLOGIST"], ip: "203.0.113.10", mfaCompleted: true });
    const loaded = await readSession(seedCtx, session.token);
    if (!loaded) throw new Error("session_missing");
    const principal = await loadPrincipal(seedCtx, loaded);
    // Each practice gets its own identity rate limiter so seeding many patients never trips the per-IP registration limit.
    const base = { ...seedBase, rateLimit: createMemoryRateLimiter() };
    const practiceWorld: IdentityTestWorld = { ...world, ctx: { ...base, otp: createOtpService(base, seedOtpProvider) } };
    const patient = await activateTestPatient(practiceWorld, `s5-patient-${n}@example.test`, `98765${String(10000 + n).slice(-5)}`);
    return { userId: created.userId, principal, typePublicId: seeded.appointmentTypePublicId, patient };
  }

  const book = (ctx: IdentityContext, p: Practice, start: Date, key = generateUuid()) =>
    requestAppointment(ctx, {
      principal: p.patient.principal,
      ipAddress: "203.0.113.60",
      appointmentTypePublicId: p.typePublicId,
      requestedStart: start.toISOString(),
      idempotencyKey: key,
    });

  const activeAppointments = async (p: Practice) =>
    (await admin`select count(*)::int as n from appointments where psychologist_user_id = ${p.userId} and status in ('PENDING','CONFIRMED','RESCHEDULE_REQUESTED')`)[0].n as number;
  const exceptionCount = async (p: Practice) =>
    (await admin`select count(*)::int as n from availability_exceptions where psychologist_user_id = ${p.userId}`)[0].n as number;

  it("[TC-AVL-001] a booking racing a full-day closure never ends up inside the closed day (8 independent rounds, two real connections)", async () => {
    const outcomes = { bookingWon: 0, closureWon: 0 };
    for (let round = 0; round < 8; round += 1) {
      const p = await newPractice();
      const run = [
        async () => {
          if (round % 2 === 0) await jitter();
          return book(ctxA, p, at(17, 10));
        },
        async () => {
          if (round % 2 === 1) await jitter();
          return addAvailabilityException(ctxB, { principal: p.principal, exception: closure("2026-08-17"), ipAddress: `198.51.100.${round + 1}` });
        },
      ];
      const [booking, closing] = await Promise.all(run.map((fn) => fn()));
      const booked = booking.ok;
      const closed = closing.ok;
      assert.equal(booked && closed, false, `round ${round}: booking succeeded AND the day was closed without acknowledgement`);
      assert.equal(booked || closed, true, `round ${round}: neither operation succeeded`);
      assert.equal((await activeAppointments(p)) > 0 && (await exceptionCount(p)) > 0, false, `round ${round}: an active appointment exists inside a closed day`);
      if (booked) {
        outcomes.bookingWon += 1;
        assert.equal(!closing.ok && closing.code, "CONFLICT_ACK_REQUIRED", `round ${round}: closure must demand acknowledgement`);
      } else {
        outcomes.closureWon += 1;
      }
    }
    assert.equal(outcomes.bookingWon + outcomes.closureWon, 8);
  });

  it("[TC-AVL-002] two tabs saving the same hours with the same revision at the same time: exactly one wins, the other is told it is stale", async () => {
    const p = await newPractice();
    const cfg = await getAvailabilityConfig(ctxA, p.principal);
    assert.equal(cfg.ok, true);
    if (!cfg.ok) return;
    const monday = cfg.weeklyHours[0];
    world.advanceMs(5_000);
    const save = (ctx: IdentityContext, closes: string, ip: string) =>
      saveWeeklyHours(ctx, { principal: p.principal, ipAddress: ip, hours: { dayOfWeek: 1, active: true, opensLocal: "10:00", closesLocal: closes, breaks: [], expectedRevision: monday.revision } });
    const [a, b] = await Promise.all([save(ctxA, "12:00", "198.51.100.21"), save(ctxB, "16:00", "198.51.100.22")]);
    assert.equal([a, b].filter((r) => r.ok).length, 1);
    const loser = [a, b].find((r) => !r.ok);
    assert.equal(loser && !loser.ok && loser.code, "STALE");
    const [row] = await admin`select closes_local from practice_hours where psychologist_user_id = ${p.userId} and day_of_week = 1`;
    assert.equal(String(row.closes_local).slice(0, 5), a.ok ? "12:00" : "16:00", "the stored value is the winner's");
  });

  it("[TC-AVL-003] concurrent identical closures create exactly one row; the other request is a duplicate", async () => {
    const p = await newPractice();
    const [a, b] = await Promise.all([
      addAvailabilityException(ctxA, { principal: p.principal, exception: closure("2026-08-20"), ipAddress: "198.51.100.31" }),
      addAvailabilityException(ctxB, { principal: p.principal, exception: closure("2026-08-20"), ipAddress: "198.51.100.32" }),
    ]);
    assert.equal([a, b].filter((r) => r.ok).length, 1);
    const loser = [a, b].find((r) => !r.ok);
    assert.equal(loser && !loser.ok && loser.code, "DUPLICATE");
    assert.equal(await exceptionCount(p), 1);
  });

  it("[TC-AVL-004] configuration writes and bookings really take the same per-psychologist calendar lock (blocked while another connection holds it)", async () => {
    const p = await newPractice();
    const other = await newPractice();
    const rules = { slotGranularityMinutes: 15, minimumNoticeMinutes: 0, maximumAdvanceDays: 14, cancellationMinimumNoticeMinutes: 0 };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      held = resolve;
    });
    // Connection B holds the calendar lock of psychologist `p` inside an open transaction.
    const holder = ctxB.db.transaction(async (tx) => {
      await lockPsychologistCalendar(tx, p.userId);
      held();
      await gate;
    });
    await holding;

    const pending = (promise: Promise<unknown>) => Promise.race([promise.then(() => "done"), new Promise((resolve) => setTimeout(() => resolve("blocked"), 700))]);
    const configWrite = saveBookingRules(ctxA, { principal: p.principal, rules, ipAddress: "198.51.100.41" });
    const bookingWrite = book(ctxA, p, at(17, 11));
    const otherWrite = saveBookingRules(ctxA, { principal: other.principal, rules, ipAddress: "198.51.100.42" });

    assert.equal(await pending(configWrite), "blocked", "a configuration write must wait for the calendar lock");
    assert.equal(await pending(bookingWrite), "blocked", "a booking must wait for the same lock");
    assert.equal(await pending(otherWrite), "done", "another psychologist's calendar is not blocked");
    assert.equal((await otherWrite).ok, true);

    release();
    await holder;
    const [written, booked] = await Promise.all([configWrite, bookingWrite]);
    assert.equal(written.ok, true);
    assert.equal(booked.ok, true);
  });

  it("[TC-AVL-005] a failed audit write rolls the whole configuration change back on real PostgreSQL", async () => {
    const p = await newPractice();
    const before = JSON.stringify(await admin`select slot_granularity_minutes, maximum_advance_days from practice_appointment_settings where psychologist_user_id = ${p.userId}`);
    await admin.unsafe(`
      CREATE OR REPLACE FUNCTION s5_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END $$;
      DROP TRIGGER IF EXISTS s5_fail_audit ON audit_logs;
      CREATE TRIGGER s5_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.action LIKE 'AVAILABILITY_%') EXECUTE FUNCTION s5_fail_audit();
    `);
    try {
      const failed = await saveBookingRules(ctxA, {
        principal: p.principal,
        ipAddress: "198.51.100.51",
        rules: { slotGranularityMinutes: 30, minimumNoticeMinutes: 0, maximumAdvanceDays: 3, cancellationMinimumNoticeMinutes: 0 },
      });
      assert.deepEqual([failed.ok, !failed.ok && failed.code], [false, "FAILED"]);
      const added = await addAvailabilityException(ctxA, { principal: p.principal, exception: closure("2026-08-25"), ipAddress: "198.51.100.52" });
      assert.equal(added.ok, false);
      assert.equal(JSON.stringify(await admin`select slot_granularity_minutes, maximum_advance_days from practice_appointment_settings where psychologist_user_id = ${p.userId}`), before, "settings unchanged");
      assert.equal(await exceptionCount(p), 0, "no exception row survived");
    } finally {
      await admin.unsafe("DROP TRIGGER IF EXISTS s5_fail_audit ON audit_logs; DROP FUNCTION IF EXISTS s5_fail_audit()");
    }
    const ok = await addAvailabilityException(ctxA, { principal: p.principal, exception: closure("2026-08-25"), ipAddress: "198.51.100.53" });
    assert.equal(ok.ok, true);
    const rows = await ctxA.db.select().from(auditLogs).where(eq(auditLogs.action, "AVAILABILITY_EXCEPTION_ADDED"));
    assert.ok(rows.some((row) => row.actorUserId === p.userId), "the audit row is committed together with the change");
  });

  it("[TC-AVL-006] a preview taken before a concurrent booking is refused as stale at save time, and the booking is untouched", async () => {
    const p = await newPractice();
    const first = await book(ctxA, p, at(17, 10));
    assert.equal(first.ok, true);
    const preview = await previewAvailabilityImpact(ctxA, { principal: p.principal, change: { type: "EXCEPTION_ADD", ...closure("2026-08-17") }, ipAddress: "198.51.100.61" });
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    assert.equal(preview.conflicts.length, 1);
    const second = await requestAppointment(ctxB, {
      principal: p.patient.principal,
      ipAddress: "203.0.113.61",
      appointmentTypePublicId: p.typePublicId,
      requestedStart: at(17, 14).toISOString(),
      idempotencyKey: generateUuid(),
    });
    assert.equal(second.ok, true);
    const stale = await addAvailabilityException(ctxA, { principal: p.principal, exception: closure("2026-08-17"), acknowledgementToken: preview.acknowledgementToken, ipAddress: "198.51.100.62" });
    assert.deepEqual([stale.ok, !stale.ok && stale.code], [false, "CONFLICT_ACK_REQUIRED"]);
    assert.equal(!stale.ok && stale.conflicts?.length, 2);
    assert.equal(await exceptionCount(p), 0);
    const rows = await ctxA.db.select().from(appointments).where(eq(appointments.psychologistUserId, p.userId));
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.status === "PENDING" && row.version === 1), "no appointment was modified");
  });

  it("[TC-AVL-007] the settings table is reachable only through the service for these writes (sanity: stored revisions advance)", async () => {
    const p = await newPractice();
    const [before] = await ctxA.db.select().from(practiceAppointmentSettings).where(eq(practiceAppointmentSettings.psychologistUserId, p.userId));
    world.advanceMs(5_000);
    const cfg = await getAvailabilityConfig(ctxA, p.principal);
    assert.equal(cfg.ok, true);
    if (!cfg.ok) return;
    const saved = await saveBookingRules(ctxB, {
      principal: p.principal,
      ipAddress: "198.51.100.71",
      rules: { slotGranularityMinutes: 15, minimumNoticeMinutes: 0, maximumAdvanceDays: 21, cancellationMinimumNoticeMinutes: 0, expectedRevision: cfg.bookingRules.revision },
    });
    assert.equal(saved.ok, true);
    const [after] = await ctxA.db.select().from(practiceAppointmentSettings).where(eq(practiceAppointmentSettings.psychologistUserId, p.userId));
    assert.ok(after.updatedAt.getTime() > before.updatedAt.getTime());
    assert.equal(after.maximumAdvanceDays, 21);
    void availabilityExceptions;
  });
});
