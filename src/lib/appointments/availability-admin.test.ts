import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { availabilityService } from "@/lib/appointments/availability";
import {
  addAvailabilityException,
  getAvailabilityConfig,
  previewAvailabilityImpact,
  removeAvailabilityException,
  saveAppointmentType,
  saveBookingRules,
  saveWeeklyHours,
  setAppointmentTypeActive,
  type AdminFailure,
  type AdminSuccess,
} from "@/lib/appointments/availability-admin";
import { requestAppointment } from "@/lib/appointments/booking";
import { confirmAppointment } from "@/lib/appointments/lifecycle";
import { seedTestPracticeConfiguration } from "@/lib/appointments/seed";
import { appointmentHistory, appointments, availabilityExceptions } from "@/lib/appointments/schema";
import { createBookingTestWorld, type BookingTestWorld } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import { generateUuid } from "@/lib/identity/crypto";
import { loadPrincipal } from "@/lib/identity/principal";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { auditLogs } from "@/lib/identity/schema";
import { createSession, readSession } from "@/lib/identity/sessions";

const MON = "2026-08-17"; // seeded practice hours: Monday-Friday 10:00-18:00, break 13:00-14:00; world clock 2026-08-14 09:00Z
const TUE = "2026-08-18";
const at = (day: number, hour: number) => zonedCivilToUtc({ year: 2026, month: 8, day, hour, minute: 0, second: 0 });

type Result = AdminSuccess | AdminFailure;
const failed = (r: Result): AdminFailure => {
  assert.equal(r.ok, false);
  return r as AdminFailure;
};
const succeeded = (r: Result): AdminSuccess => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as AdminSuccess;
};

describe("M14 S2 availability-admin service", () => {
  const worlds: BookingTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length > 0) {
      await worlds.pop()?.close();
    }
  });

  async function setup() {
    const w = await createBookingTestWorld();
    worlds.push(w);
    return w;
  }

  async function book(w: BookingTestWorld, start: Date, principal = w.patientA.principal) {
    const result = await requestAppointment(w.ctx, {
      principal,
      ipAddress: "203.0.113.50",
      appointmentTypePublicId: w.appointmentTypePublicId,
      requestedStart: start.toISOString(),
      idempotencyKey: generateUuid(),
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    if (!result.ok) throw new Error("book_failed");
    return result.appointment.publicId;
  }

  async function otherPsychologist(w: BookingTestWorld) {
    const created = await provisionPrivilegedUser(w.ctx, {
      role: "PSYCHOLOGIST",
      email: "other-psy@example.test",
      password: "correct-horse-battery",
      displayName: "Other Psychologist",
    });
    assert.equal(created.ok, true);
    if (!created.ok) throw new Error("other_failed");
    const seeded = await seedTestPracticeConfiguration(w.ctx.db, created.userId, w.ctx.now());
    const session = await createSession(w.ctx, { userId: created.userId, roles: ["PSYCHOLOGIST"], ip: "203.0.113.10", mfaCompleted: true });
    const loaded = await readSession(w.ctx, session.token);
    assert.ok(loaded);
    return { principal: await loadPrincipal(w.ctx, loaded), userId: created.userId, typePublicId: seeded.appointmentTypePublicId };
  }

  const client = (w: BookingTestWorld) => (w.ctx.db as unknown as { $client: { exec: (s: string) => Promise<unknown> } }).$client;

  async function configOf(w: BookingTestWorld, principal = w.psychologistPrincipal) {
    const config = await getAvailabilityConfig(w.ctx, principal);
    assert.equal(config.ok, true);
    return config as Extract<typeof config, { ok: true }>;
  }

  async function auditActions(w: BookingTestWorld) {
    return (await w.ctx.db.select().from(auditLogs)).map((row) => row.action);
  }

  async function appointmentRows(w: BookingTestWorld) {
    const rows = await w.ctx.db.select().from(appointments);
    const history = await w.ctx.db.select().from(appointmentHistory);
    return JSON.stringify({ rows: rows.sort((a, b) => a.publicId.localeCompare(b.publicId)), history: history.length });
  }

  const hours = (over: Record<string, unknown> = {}) => ({
    dayOfWeek: 1,
    active: true,
    opensLocal: "10:00",
    closesLocal: "18:00",
    breaks: [{ startsLocal: "13:00", endsLocal: "14:00" }],
    ...over,
  });
  const closure = (localDate: string) => ({ kind: "FULL_DAY_CLOSURE", localDate });
  const typeInput = (over: Record<string, unknown> = {}) => ({
    name: "Intro session",
    description: "First meeting",
    durationMinutes: 30,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 10,
    ...over,
  });
  const rules = (over: Record<string, unknown> = {}) => ({
    slotGranularityMinutes: 15,
    minimumNoticeMinutes: 0,
    maximumAdvanceDays: 14,
    cancellationMinimumNoticeMinutes: 0,
    ...over,
  });

  // ------------------------------------------------------------------ authorization
  describe("authorization matrix", () => {
    it("only the psychologist may use any operation; everyone else is refused and nothing is written", async () => {
      const w = await setup();
      const before = JSON.stringify(await configOf(w));
      const exceptionId = generateUuid();
      const calls: [string, (p: typeof w.psychologistPrincipal | null) => Promise<Result | { ok: boolean }>][] = [
        ["saveWeeklyHours", (principal) => saveWeeklyHours(w.ctx, { principal, hours: hours({ closesLocal: "12:00", breaks: [] }) })],
        ["addAvailabilityException", (principal) => addAvailabilityException(w.ctx, { principal, exception: closure("2026-08-25") })],
        ["removeAvailabilityException", (principal) => removeAvailabilityException(w.ctx, { principal, exceptionId })],
        ["saveBookingRules", (principal) => saveBookingRules(w.ctx, { principal, rules: rules({ maximumAdvanceDays: 3 }) })],
        ["saveAppointmentType", (principal) => saveAppointmentType(w.ctx, { principal, appointmentType: typeInput() })],
        ["setAppointmentTypeActive", (principal) => setAppointmentTypeActive(w.ctx, { principal, publicId: w.appointmentTypePublicId, active: false })],
        ["previewAvailabilityImpact", (principal) => previewAvailabilityImpact(w.ctx, { principal, change: { type: "BOOKING_RULES", ...rules() } })],
        ["getAvailabilityConfig", (principal) => getAvailabilityConfig(w.ctx, principal)],
      ];
      for (const [name, call] of calls) {
        for (const [who, principal, code] of [
          ["anonymous", null, "UNAUTHENTICATED"],
          ["patient A", w.patientA.principal, "FORBIDDEN"],
          ["patient B", w.patientB.principal, "FORBIDDEN"],
        ] as const) {
          const result = (await call(principal)) as AdminFailure;
          assert.equal(result.ok, false, `${name} as ${who}`);
          assert.equal(result.code, code, `${name} as ${who}`);
        }
      }
      assert.equal(JSON.stringify(await configOf(w)), before);
      const actions = await auditActions(w);
      assert.equal(actions.filter((a) => a !== "AVAILABILITY_CHANGE_DENIED" && a.startsWith("AVAILAB")).length, 0);
      assert.ok(actions.includes("AVAILABILITY_CHANGE_DENIED"));
      // and the positive half of the matrix: the psychologist is allowed
      succeeded(await saveBookingRules(w.ctx, { principal: w.psychologistPrincipal, rules: rules({ maximumAdvanceDays: 21 }) }));
    });

    it("an inactive psychologist account is refused", async () => {
      const w = await setup();
      const { users } = await import("@/lib/identity/schema");
      await w.ctx.db.update(users).set({ status: "SUSPENDED" }).where(eq(users.id, w.psychologistUserId));
      const result = failed(await saveBookingRules(w.ctx, { principal: w.psychologistPrincipal, rules: rules() }));
      assert.equal(result.code, "FORBIDDEN");
    });
  });

  // ------------------------------------------------------------------ cross-psychologist isolation
  describe("cross-psychologist isolation", () => {
    it("a second psychologist cannot read, change or remove the first one's configuration", async () => {
      const w = await setup();
      const p2 = await otherPsychologist(w);
      succeeded(await addAvailabilityException(w.ctx, { principal: w.psychologistPrincipal, exception: closure("2026-08-25") }));
      const first = await configOf(w);
      const exceptionId = first.exceptions[0].id;
      const firstBefore = JSON.stringify(first);

      assert.equal(failed(await removeAvailabilityException(w.ctx, { principal: p2.principal, exceptionId })).code, "NOT_FOUND");
      assert.equal(
        failed(await saveAppointmentType(w.ctx, { principal: p2.principal, appointmentType: typeInput({ publicId: w.appointmentTypePublicId }) })).code,
        "NOT_FOUND",
      );
      assert.equal(failed(await setAppointmentTypeActive(w.ctx, { principal: p2.principal, publicId: w.appointmentTypePublicId, active: false })).code, "NOT_FOUND");
      succeeded(await saveWeeklyHours(w.ctx, { principal: p2.principal, hours: hours({ closesLocal: "12:00", breaks: [] }) }));
      succeeded(await saveBookingRules(w.ctx, { principal: p2.principal, rules: rules({ maximumAdvanceDays: 3 }) }));

      assert.equal(JSON.stringify(await configOf(w)), firstBefore, "first psychologist's configuration is untouched");
      const second = await configOf(w, p2.principal);
      assert.equal(JSON.stringify(second).includes(w.appointmentTypePublicId), false);
      assert.equal(second.exceptions.some((row) => row.id === exceptionId), false);
      assert.equal(second.appointmentTypes.every((row) => row.publicId === p2.typePublicId), true);
      const rows = await w.ctx.db.select().from(availabilityExceptions).where(eq(availabilityExceptions.id, exceptionId));
      assert.equal(rows.length, 1);
    });

    it("conflicts only ever include the caller's own appointments", async () => {
      const w = await setup();
      const p2 = await otherPsychologist(w);
      await book(w, at(17, 10));
      const preview = await previewAvailabilityImpact(w.ctx, { principal: p2.principal, change: { type: "EXCEPTION_ADD", ...closure(MON) } });
      assert.equal(preview.ok, true);
      if (preview.ok) assert.equal(preview.conflicts.length, 0);
      succeeded(await addAvailabilityException(w.ctx, { principal: p2.principal, exception: closure(MON) }));
    });
  });

  // ------------------------------------------------------------------ validation and boundaries
  describe("validation and boundary cases", () => {
    it("rejects invalid input with VALIDATION and writes nothing", async () => {
      const w = await setup();
      const before = JSON.stringify(await configOf(w));
      const p = w.psychologistPrincipal;
      const badHours: Record<string, unknown>[] = [
        hours({ dayOfWeek: 0 }),
        hours({ dayOfWeek: 8 }),
        hours({ opensLocal: "18:00", closesLocal: "10:00" }),
        hours({ opensLocal: "10:00", closesLocal: "10:00" }),
        hours({ opensLocal: "9:00" }),
        hours({ closesLocal: "24:00" }),
        hours({ breaks: [{ startsLocal: "09:00", endsLocal: "11:00" }] }),
        hours({ breaks: [{ startsLocal: "17:00", endsLocal: "19:00" }] }),
        hours({ breaks: [{ startsLocal: "13:00", endsLocal: "13:00" }] }),
        hours({ breaks: [{ startsLocal: "12:00", endsLocal: "13:30" }, { startsLocal: "13:00", endsLocal: "14:00" }] }),
        hours({ breaks: Array.from({ length: 7 }, (_, i) => ({ startsLocal: `${String(10 + i).padStart(2, "0")}:00`, endsLocal: `${String(10 + i).padStart(2, "0")}:30` })) }),
        hours({ psychologistUserId: generateUuid() }),
      ];
      for (const input of badHours) {
        assert.equal(failed(await saveWeeklyHours(w.ctx, { principal: p, hours: input })).code, "VALIDATION", JSON.stringify(input));
      }
      const badExceptions: Record<string, unknown>[] = [
        { kind: "FULL_DAY_CLOSURE" },
        { kind: "FULL_DAY_CLOSURE", localDate: "2026-02-30" },
        { kind: "FULL_DAY_CLOSURE", localDate: "25-12-2026" },
        { kind: "CUSTOM_AVAILABILITY", localDate: "2026-08-20" },
        { kind: "CUSTOM_AVAILABILITY", localDate: "2026-08-20", opensLocal: "12:00", closesLocal: "11:00" },
        { kind: "UNAVAILABLE_PERIOD" },
        { kind: "UNAVAILABLE_PERIOD", startsAt: "2026-08-20T10:00:00Z", endsAt: "2026-08-20T10:00:00Z" },
        { kind: "UNAVAILABLE_PERIOD", startsAt: "2026-01-01T00:00:00Z", endsAt: "2027-06-01T00:00:00Z" },
        { kind: "SOMETHING_ELSE", localDate: "2026-08-20" },
        { kind: "FULL_DAY_CLOSURE", localDate: "2026-08-20", note: "x".repeat(201) },
      ];
      for (const input of badExceptions) {
        assert.equal(failed(await addAvailabilityException(w.ctx, { principal: p, exception: input })).code, "VALIDATION", JSON.stringify(input));
      }
      for (const input of [
        rules({ slotGranularityMinutes: 4 }),
        rules({ slotGranularityMinutes: 121 }),
        rules({ maximumAdvanceDays: 0 }),
        rules({ maximumAdvanceDays: 731 }),
        rules({ minimumNoticeMinutes: -1 }),
        rules({ cancellationMinimumNoticeMinutes: 43_201 }),
        rules({ slotGranularityMinutes: 12.5 }),
      ]) {
        assert.equal(failed(await saveBookingRules(w.ctx, { principal: p, rules: input })).code, "VALIDATION", JSON.stringify(input));
      }
      for (const input of [
        typeInput({ durationMinutes: 4 }),
        typeInput({ durationMinutes: 481 }),
        typeInput({ bufferBeforeMinutes: 241 }),
        typeInput({ bufferAfterMinutes: -1 }),
        typeInput({ name: "" }),
        typeInput({ name: "   " }),
        typeInput({ name: "n".repeat(81) }),
        typeInput({ description: "d".repeat(501) }),
        typeInput({ publicId: "ATY-lowercase" }),
      ]) {
        assert.equal(failed(await saveAppointmentType(w.ctx, { principal: p, appointmentType: input })).code, "VALIDATION", JSON.stringify(input));
      }
      assert.equal(failed(await removeAvailabilityException(w.ctx, { principal: p, exceptionId: "not-a-uuid" })).code, "VALIDATION");
      assert.equal(failed(await setAppointmentTypeActive(w.ctx, { principal: p, publicId: w.appointmentTypePublicId, active: "yes" })).code, "VALIDATION");
      assert.equal(JSON.stringify(await configOf(w)), before);
      assert.equal((await auditActions(w)).filter((a) => a.startsWith("AVAILABILITY_") && a !== "AVAILABILITY_CHANGE_DENIED").length, 0);
    });

    it("accepts every boundary value", async () => {
      const w = await setup();
      const p = w.psychologistPrincipal;
      const sixBreaks = Array.from({ length: 6 }, (_, i) => ({ startsLocal: `${String(10 + i * 2).padStart(2, "0")}:00`, endsLocal: `${String(10 + i * 2).padStart(2, "0")}:30` }));
      succeeded(await saveWeeklyHours(w.ctx, { principal: p, hours: hours({ opensLocal: "00:00", closesLocal: "23:59", breaks: sixBreaks }) }));
      succeeded(await saveWeeklyHours(w.ctx, { principal: p, hours: hours({ dayOfWeek: 2, opensLocal: "10:00", closesLocal: "18:00", breaks: [{ startsLocal: "10:00", endsLocal: "18:00" }] }) }));
      succeeded(await saveWeeklyHours(w.ctx, { principal: p, hours: hours({ dayOfWeek: 7, active: false, breaks: [] }) }));
      for (const [granularity, advance] of [[5, 1], [120, 730]] as const) {
        succeeded(await saveBookingRules(w.ctx, { principal: p, rules: rules({ slotGranularityMinutes: granularity, maximumAdvanceDays: advance, minimumNoticeMinutes: 0, cancellationMinimumNoticeMinutes: 43_200 }) }));
      }
      succeeded(await saveBookingRules(w.ctx, { principal: p, rules: { slotGranularityMinutes: null, minimumNoticeMinutes: null, maximumAdvanceDays: null, cancellationMinimumNoticeMinutes: null } }));
      for (const [duration, before, after] of [[5, 0, 0], [480, 240, 240]] as const) {
        succeeded(await saveAppointmentType(w.ctx, { principal: p, appointmentType: typeInput({ name: `T${duration}`, durationMinutes: duration, bufferBeforeMinutes: before, bufferAfterMinutes: after }) }));
      }
      // date range: today and today + 730 days are allowed, +731 is not, yesterday is not
      succeeded(await addAvailabilityException(w.ctx, { principal: p, exception: closure("2026-08-14") }));
      succeeded(await addAvailabilityException(w.ctx, { principal: p, exception: closure("2028-08-13") }));
      assert.equal(failed(await addAvailabilityException(w.ctx, { principal: p, exception: closure("2028-08-14") })).code, "OUT_OF_RANGE");
      assert.equal(failed(await addAvailabilityException(w.ctx, { principal: p, exception: closure("2026-08-13") })).code, "OUT_OF_RANGE");
      assert.equal(failed(await addAvailabilityException(w.ctx, { principal: p, exception: { kind: "UNAVAILABLE_PERIOD", startsAt: "2026-08-01T00:00:00Z", endsAt: "2026-08-10T00:00:00Z" } })).code, "OUT_OF_RANGE");
      succeeded(await addAvailabilityException(w.ctx, { principal: p, exception: { kind: "UNAVAILABLE_PERIOD", startsAt: "2026-09-01T04:00:00Z", endsAt: "2026-09-01T06:00:00Z" } }));
    });

    it("refuses a duplicate full-day closure and enforces the stored-exception limit", async () => {
      const w = await setup();
      const p = w.psychologistPrincipal;
      succeeded(await addAvailabilityException(w.ctx, { principal: p, exception: closure("2026-08-25") }));
      assert.equal(failed(await addAvailabilityException(w.ctx, { principal: p, exception: closure("2026-08-25") })).code, "DUPLICATE");
      succeeded(await addAvailabilityException(w.ctx, { principal: p, exception: { kind: "CUSTOM_AVAILABILITY", localDate: "2026-08-25", opensLocal: "10:00", closesLocal: "11:00" } }));
      const rows = Array.from({ length: 365 }, (_, i) => ({
        id: generateUuid(),
        psychologistUserId: w.psychologistUserId,
        kind: "CUSTOM_AVAILABILITY",
        localDate: new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10),
        startsAt: null,
        endsAt: null,
        opensLocal: "10:00",
        closesLocal: "11:00",
        note: null,
        createdAt: w.ctx.now(),
      }));
      await w.ctx.db.insert(availabilityExceptions).values(rows);
      assert.equal(failed(await addAvailabilityException(w.ctx, { principal: p, exception: closure("2026-08-26") })).code, "LIMIT_EXCEEDED");
    });
  });

  // ------------------------------------------------------------------ success paths, audit, slot effect
  describe("successful changes", () => {
    it("persist, are audited without personal data, and change the slots patients can see", async () => {
      const w = await setup();
      const p = w.psychologistPrincipal;
      succeeded(await saveWeeklyHours(w.ctx, { principal: p, hours: hours({ closesLocal: "12:00", breaks: [] }) }));
      const config = await configOf(w);
      const { revision, ...monday } = config.weeklyHours[0];
      assert.deepEqual(monday, { dayOfWeek: 1, active: true, opensLocal: "10:00", closesLocal: "12:00", breaks: [] });
      assert.notEqual(revision, "none");
      const slots = await availabilityService.getAvailableSlots(w.ctx, { appointmentTypePublicId: w.appointmentTypePublicId, dateLocal: MON });
      assert.equal(slots.ok, true);
      if (slots.ok) {
        assert.ok(slots.slots.length > 0);
        assert.ok(slots.slots.every((slot) => new Date(slot.end) <= at(17, 12)));
      }
      succeeded(await addAvailabilityException(w.ctx, { principal: p, exception: closure(TUE) }));
      const closed = await availabilityService.getAvailableSlots(w.ctx, { appointmentTypePublicId: w.appointmentTypePublicId, dateLocal: TUE });
      assert.equal(closed.ok && closed.slots.length, 0);
      const id = (await configOf(w)).exceptions[0].id;
      succeeded(await removeAvailabilityException(w.ctx, { principal: p, exceptionId: id }));
      const reopened = await availabilityService.getAvailableSlots(w.ctx, { appointmentTypePublicId: w.appointmentTypePublicId, dateLocal: TUE });
      assert.ok(reopened.ok && reopened.slots.length > 0);

      const logs = await w.ctx.db.select().from(auditLogs);
      const actions = logs.map((row) => row.action);
      for (const expected of ["AVAILABILITY_HOURS_UPDATED", "AVAILABILITY_EXCEPTION_ADDED", "AVAILABILITY_EXCEPTION_REMOVED"]) {
        assert.ok(actions.includes(expected), expected);
      }
      const text = JSON.stringify(logs.filter((row) => row.action.startsWith("AVAILABILITY_")));
      for (const secret of [w.patientA.email, w.patientB.email, w.patientA.userId]) assert.equal(text.includes(secret), false);
      assert.ok(logs.filter((row) => row.action === "AVAILABILITY_HOURS_UPDATED").every((row) => row.actorUserId === w.psychologistUserId && row.result === "SUCCESS"));
    });
  });

  // ------------------------------------------------------------------ safeguard A
  describe("conflict revalidation (safeguard A)", () => {
    it("requires acknowledgement, never trusts the preview, and never modifies the appointment", async () => {
      const w = await setup();
      const p = w.psychologistPrincipal;
      const ref = await book(w, at(17, 10));
      const appointmentsBefore = await appointmentRows(w);

      const first = failed(await addAvailabilityException(w.ctx, { principal: p, exception: closure(MON) }));
      assert.equal(first.code, "CONFLICT_ACK_REQUIRED");
      assert.deepEqual(first.conflicts?.map((c) => [c.publicId, c.kind]), [[ref, "OUTSIDE_WORKING_WINDOWS"]]);
      assert.equal((await configOf(w)).exceptions.length, 0, "nothing was written without acknowledgement");
      assert.equal(failed(await addAvailabilityException(w.ctx, { principal: p, exception: closure(MON), acknowledgementToken: "forged" })).code, "CONFLICT_ACK_REQUIRED");

      const done = succeeded(await addAvailabilityException(w.ctx, { principal: p, exception: closure(MON), acknowledgementToken: first.acknowledgementToken }));
      assert.equal(done.acknowledgedConflicts, 1);
      assert.equal((await configOf(w)).exceptions.length, 1);
      assert.equal(await appointmentRows(w), appointmentsBefore, "the appointment (status, times, version, history) is unchanged");
      const actions = await w.ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "AVAILABILITY_EXCEPTION_ADDED"));
      assert.equal((actions[0].metadata as { acknowledged: boolean }).acknowledged, true);
    });

    it("covers narrowed hours, ignores changes that still fit, and does not re-report existing conflicts", async () => {
      const w = await setup();
      const p = w.psychologistPrincipal;
      const ref = await book(w, at(17, 10));
      const narrow = failed(await saveWeeklyHours(w.ctx, { principal: p, hours: hours({ opensLocal: "10:00", closesLocal: "10:15", breaks: [] }) }));
      assert.equal(narrow.code, "CONFLICT_ACK_REQUIRED");
      assert.equal(narrow.conflicts?.[0].publicId, ref);
      // still fits: moving the break, extending hours, other weekdays
      succeeded(await saveWeeklyHours(w.ctx, { principal: p, hours: hours({ breaks: [{ startsLocal: "15:00", endsLocal: "16:00" }] }) }));
      succeeded(await saveWeeklyHours(w.ctx, { principal: p, hours: hours({ opensLocal: "08:00", closesLocal: "20:00" }) }));
      succeeded(await saveWeeklyHours(w.ctx, { principal: p, hours: hours({ dayOfWeek: 3, active: false, breaks: [] }) }));
      // acknowledge the narrowing, then an unrelated change must not report the same appointment again
      succeeded(await saveWeeklyHours(w.ctx, { principal: p, hours: hours({ opensLocal: "10:00", closesLocal: "10:15", breaks: [] }), acknowledgementToken: narrow.acknowledgementToken }));
      const unrelated = succeeded(await addAvailabilityException(w.ctx, { principal: p, exception: closure("2026-08-26") }));
      assert.equal(unrelated.conflicts.length, 0);
    });

    it("a stale acknowledgement is refused when the conflict set changed between preview and save", async () => {
      const w = await setup();
      const p = w.psychologistPrincipal;
      const first = await book(w, at(17, 10));
      const change = { type: "EXCEPTION_ADD", ...closure(MON) };
      const preview = await previewAvailabilityImpact(w.ctx, { principal: p, change });
      assert.equal(preview.ok, true);
      if (!preview.ok) return;
      assert.equal(preview.conflicts.length, 1);

      // another booking lands on the same day after the preview
      const second = await book(w, at(17, 11), w.patientB.principal);
      const stale = failed(await addAvailabilityException(w.ctx, { principal: p, exception: closure(MON), acknowledgementToken: preview.acknowledgementToken }));
      assert.equal(stale.code, "CONFLICT_ACK_REQUIRED");
      assert.deepEqual(stale.conflicts?.map((c) => c.publicId).sort(), [first, second].sort());
      assert.notEqual(stale.acknowledgementToken, preview.acknowledgementToken);
      assert.equal((await configOf(w)).exceptions.length, 0);

      // a status change of an affected appointment also invalidates a token
      const fresh = failed(await addAvailabilityException(w.ctx, { principal: p, exception: closure(MON) }));
      const confirmed = await confirmAppointment(w.ctx, { principal: p, publicId: first });
      assert.equal(confirmed.ok, true);
      const afterConfirm = failed(await addAvailabilityException(w.ctx, { principal: p, exception: closure(MON), acknowledgementToken: fresh.acknowledgementToken }));
      assert.notEqual(afterConfirm.acknowledgementToken, fresh.acknowledgementToken);

      // a token cannot be reused for a different change (Tuesday has its own appointment, so it has its own conflict set)
      await book(w, at(18, 10), w.patientB.principal);
      const otherDay = failed(await addAvailabilityException(w.ctx, { principal: p, exception: closure(TUE), acknowledgementToken: afterConfirm.acknowledgementToken }));
      assert.equal(otherDay.code, "CONFLICT_ACK_REQUIRED");
      assert.notEqual(otherDay.acknowledgementToken, afterConfirm.acknowledgementToken);
      assert.equal((await configOf(w)).exceptions.length, 0);

      // only the fresh token succeeds
      succeeded(await addAvailabilityException(w.ctx, { principal: p, exception: closure(MON), acknowledgementToken: afterConfirm.acknowledgementToken }));
    });

    it("a booking racing a closure never ends up inside a closed day (serialised on one connection here; real concurrency is stage S5)", async () => {
      for (let i = 0; i < 6; i += 1) {
        const w = await setup();
        const p = w.psychologistPrincipal;
        const bookingPromise = () =>
          requestAppointment(w.ctx, {
            principal: w.patientA.principal,
            ipAddress: "203.0.113.50",
            appointmentTypePublicId: w.appointmentTypePublicId,
            requestedStart: at(17, 10).toISOString(),
            idempotencyKey: generateUuid(),
          });
        const closurePromise = () => addAvailabilityException(w.ctx, { principal: p, exception: closure(MON) });
        const [booking, closing] = i % 2 === 0 ? await Promise.all([bookingPromise(), closurePromise()]) : (await Promise.all([closurePromise(), bookingPromise()])).reverse();
        const booked = (booking as { ok: boolean }).ok;
        const closed = (closing as Result).ok;
        assert.equal(booked && closed, false, "booking succeeded AND the day was closed without acknowledgement");
        const active = (await w.ctx.db.select().from(appointments)).filter((row) => ["PENDING", "CONFIRMED"].includes(row.status));
        const closureRows = await w.ctx.db.select().from(availabilityExceptions);
        assert.equal(active.length > 0 && closureRows.length > 0, false, "an active appointment exists inside a closed day");
        assert.equal(booked || closed, true, "at least one of the two operations succeeds");
        if (!closed) assert.equal((closing as AdminFailure).code, "CONFLICT_ACK_REQUIRED");
      }
    });
  });

  // ------------------------------------------------------------------ safeguard B
  describe("transactional auditing (safeguard B)", () => {
    it("rolls the configuration change back when the audit write fails", async () => {
      const w = await setup();
      const p = w.psychologistPrincipal;
      const before = JSON.stringify(await configOf(w));
      const typeCountBefore = (await configOf(w)).appointmentTypes.length;
      await client(w).exec(`
        create function pg_temp.fail_audit() returns trigger language plpgsql as $$ begin raise exception 'audit unavailable'; end $$;
        create trigger fail_availability_audit before insert on audit_logs
          for each row when (new.action like 'AVAILABILITY_%' or new.action like 'APPOINTMENT_TYPE_%') execute function pg_temp.fail_audit();
      `).catch(async () => {
        // pg_temp functions cannot back a persistent trigger on every engine; fall back to a normal function
        await client(w).exec(`
          create function fail_audit_test() returns trigger language plpgsql as $$ begin raise exception 'audit unavailable'; end $$;
          create trigger fail_availability_audit before insert on audit_logs
            for each row when (new.action like 'AVAILABILITY_%' or new.action like 'APPOINTMENT_TYPE_%') execute function fail_audit_test();
        `);
      });
      const attempts: Result[] = [
        await saveWeeklyHours(w.ctx, { principal: p, hours: hours({ closesLocal: "12:00", breaks: [] }) }),
        await addAvailabilityException(w.ctx, { principal: p, exception: closure("2026-08-25") }),
        await saveBookingRules(w.ctx, { principal: p, rules: rules({ maximumAdvanceDays: 3 }) }),
        await saveAppointmentType(w.ctx, { principal: p, appointmentType: typeInput() }),
        await setAppointmentTypeActive(w.ctx, { principal: p, publicId: w.appointmentTypePublicId, active: false }),
      ];
      for (const attempt of attempts) {
        assert.equal(failed(attempt).code, "FAILED");
      }
      assert.equal(JSON.stringify(await configOf(w)), before, "no configuration change survived the failed audit");
      assert.equal((await configOf(w)).appointmentTypes.length, typeCountBefore);
      assert.equal((await auditActions(w)).filter((a) => a.startsWith("AVAILABILITY_") && a !== "AVAILABILITY_CHANGE_DENIED").length, 0);

      await client(w).exec("drop trigger fail_availability_audit on audit_logs");
      succeeded(await addAvailabilityException(w.ctx, { principal: p, exception: closure("2026-08-25") }));
      assert.ok((await auditActions(w)).includes("AVAILABILITY_EXCEPTION_ADDED"));
    });
  });

  // ------------------------------------------------------------------ safeguard C
  describe("appointment-type integrity (safeguard C)", () => {
    it("warns about, never alters, existing bookings when duration or buffers change", async () => {
      const w = await setup();
      const p = w.psychologistPrincipal;
      const ref = await book(w, at(17, 10));
      const before = await appointmentRows(w);
      const base = { publicId: w.appointmentTypePublicId, name: "Test consultation", description: "d" };

      const longer = failed(await saveAppointmentType(w.ctx, { principal: p, appointmentType: { ...base, durationMinutes: 45, bufferBeforeMinutes: 0, bufferAfterMinutes: 10 } }));
      assert.equal(longer.code, "CONFLICT_ACK_REQUIRED");
      assert.deepEqual(longer.conflicts?.map((c) => [c.publicId, c.kind]), [[ref, "STORED_LENGTH_DIFFERS"]]);
      assert.equal((await configOf(w)).appointmentTypes.find((t) => t.publicId === w.appointmentTypePublicId)?.durationMinutes, 30);

      succeeded(await saveAppointmentType(w.ctx, { principal: p, appointmentType: { ...base, durationMinutes: 45, bufferBeforeMinutes: 0, bufferAfterMinutes: 10 }, acknowledgementToken: longer.acknowledgementToken }));
      assert.equal((await configOf(w)).appointmentTypes.find((t) => t.publicId === w.appointmentTypePublicId)?.durationMinutes, 45);
      assert.equal(await appointmentRows(w), before, "stored appointment unchanged");

      const buffers = failed(await saveAppointmentType(w.ctx, { principal: p, appointmentType: { ...base, durationMinutes: 45, bufferBeforeMinutes: 15, bufferAfterMinutes: 20 } }));
      assert.deepEqual(buffers.conflicts?.map((c) => [c.publicId, c.kind]), [[ref, "STORED_BUFFER_DIFFERS"]]);
      succeeded(await saveAppointmentType(w.ctx, { principal: p, appointmentType: { ...base, durationMinutes: 45, bufferBeforeMinutes: 15, bufferAfterMinutes: 20 }, acknowledgementToken: buffers.acknowledgementToken }));
      assert.equal(await appointmentRows(w), before);

      // new bookings use the new values; the existing appointment can still be managed
      const slots = await availabilityService.getAvailableSlots(w.ctx, { appointmentTypePublicId: w.appointmentTypePublicId, dateLocal: TUE });
      assert.ok(slots.ok && slots.slots.length > 0);
      if (slots.ok) {
        const first = slots.slots[0];
        assert.equal((new Date(first.end).getTime() - new Date(first.start).getTime()) / 60_000, 45);
      }
      assert.equal((await confirmAppointment(w.ctx, { principal: p, publicId: ref })).ok, true);
    });

    it("changes that cannot affect bookings need no acknowledgement; deactivation with future bookings does", async () => {
      const w = await setup();
      const p = w.psychologistPrincipal;
      const ref = await book(w, at(17, 10));
      const base = { publicId: w.appointmentTypePublicId, durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 10 };
      succeeded(await saveAppointmentType(w.ctx, { principal: p, appointmentType: { ...base, name: "Renamed", description: "New text" } }));
      const created = succeeded(await saveAppointmentType(w.ctx, { principal: p, appointmentType: typeInput() }));
      assert.match(created.appointmentTypePublicId ?? "", /^ATY-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
      succeeded(await setAppointmentTypeActive(w.ctx, { principal: p, publicId: created.appointmentTypePublicId, active: false }));
      succeeded(await setAppointmentTypeActive(w.ctx, { principal: p, publicId: created.appointmentTypePublicId, active: true }));

      const off = failed(await setAppointmentTypeActive(w.ctx, { principal: p, publicId: w.appointmentTypePublicId, active: false }));
      assert.deepEqual(off.conflicts?.map((c) => [c.publicId, c.kind]), [[ref, "TYPE_DEACTIVATED"]]);
      const before = await appointmentRows(w);
      succeeded(await setAppointmentTypeActive(w.ctx, { principal: p, publicId: w.appointmentTypePublicId, active: false, acknowledgementToken: off.acknowledgementToken }));
      assert.equal(await appointmentRows(w), before);
      const blocked = await availabilityService.getAvailableSlots(w.ctx, { appointmentTypePublicId: w.appointmentTypePublicId, dateLocal: TUE });
      assert.equal(blocked.ok, false, "new bookings of an inactive type are refused");
    });
  });

  // ------------------------------------------------------------------ structure
  describe("structural guarantees", () => {
    const source = readFileSync(join(process.cwd(), "src/lib/appointments/availability-admin.ts"), "utf8");

    it("every write goes through the single submit path, which locks before reading configuration", () => {
      const submit = source.slice(source.indexOf("async function submit("), source.indexOf("// ---------------------------------------------------------------- public operations"));
      assert.ok(submit.indexOf("lockPsychologistCalendar(tx, userId)") > 0);
      assert.ok(submit.indexOf("lockPsychologistCalendar(tx, userId)") < submit.indexOf("loadConfig(tx, userId)"));
      assert.ok(submit.indexOf("loadConfig(tx, userId)") < submit.indexOf("plan.persist(tx)"));
      assert.ok(submit.indexOf("plan.persist(tx)") < submit.indexOf("appendAuditLog("));
      assert.match(submit, /db: tx,/, "the audit row uses the same transaction");
      assert.match(submit, /availabilityChangeSchema\.safeParse/);
      const publicOps = ["saveWeeklyHours", "addAvailabilityException", "removeAvailabilityException", "saveBookingRules", "saveAppointmentType", "setAppointmentTypeActive"];
      for (const name of publicOps) {
        const start = source.indexOf(`export function ${name}(`);
        assert.ok(start > 0, name);
        assert.match(source.slice(start, start + 400), /return submit\(/, name);
      }
    });

    it("never inserts, updates or deletes appointment rows and never accepts a psychologist id from callers", () => {
      assert.equal(/\.(insert|update|delete)\(appointments\)/.test(source), false);
      assert.equal(/\.(insert|update|delete)\(appointmentHistory\)/.test(source), false);
      assert.equal(/psychologistUserId\s*:\s*input\./.test(source), false);
    });
  });
});
