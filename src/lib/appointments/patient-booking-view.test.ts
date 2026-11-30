import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { addAvailabilityException, saveAppointmentType, setAppointmentTypeActive } from "@/lib/appointments/availability-admin";
import { requestAppointment } from "@/lib/appointments/booking";
import { BOOKING_SAFE_MESSAGES } from "@/lib/appointments/constants";
import {
  getBookableSlots,
  getBookingView,
  getNextAvailableDays,
  type BookingViewResult,
} from "@/lib/appointments/patient-booking-view";
import {
  appointmentTypes,
  appointments,
  practiceAppointmentSettings,
  practiceHours,
} from "@/lib/appointments/schema";
import { createBookingTestWorld, insertTestException, type BookingTestWorld } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import { generateUuid } from "@/lib/identity/crypto";

// World clock: Friday 2026-08-14 09:00Z = 14:30 IST. Seed: Mon-Fri 10:00-18:00, break 13:00-14:00, granularity 15,
// notice 0, 14 days ahead, one 30-minute type with a 10-minute buffer after.
const at = (day: number, hour: number, minute = 0) => zonedCivilToUtc({ year: 2026, month: 8, day, hour, minute, second: 0 });

describe("M14 S4 patient booking view and submission safeguards", () => {
  const worlds: BookingTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length > 0) await worlds.pop()?.close();
  });
  async function setup() {
    const w = await createBookingTestWorld();
    worlds.push(w);
    return w;
  }
  const rules = (w: BookingTestWorld, values: Partial<typeof practiceAppointmentSettings.$inferInsert>) =>
    w.ctx.db.update(practiceAppointmentSettings).set(values).where(eq(practiceAppointmentSettings.psychologistUserId, w.psychologistUserId));
  const submit = (w: BookingTestWorld, start: Date, principal = w.patientA.principal, key = generateUuid(), typeId = w.appointmentTypePublicId) =>
    requestAppointment(w.ctx, { principal, ipAddress: "203.0.113.50", appointmentTypePublicId: typeId, requestedStart: start.toISOString(), idempotencyKey: key });
  const ready = (result: BookingViewResult) => {
    assert.equal(result.ok && result.state, "READY", JSON.stringify(result));
    return result as Extract<BookingViewResult, { state: "READY" }>;
  };
  const rowCount = async (w: BookingTestWorld) => (await w.ctx.db.select().from(appointments)).length;

  // ------------------------------------------------------------------ not configured
  describe("availability not configured", () => {
    it("shows the not-open state when there is no active type, no hours, only inactive hours, or no usable booking rules", async () => {
      const cases: [string, (w: BookingTestWorld) => Promise<unknown>][] = [
        ["inactive type", (w) => w.ctx.db.update(appointmentTypes).set({ active: false })],
        ["no hours", (w) => w.ctx.db.delete(practiceHours)],
        ["inactive hours", (w) => w.ctx.db.update(practiceHours).set({ active: false })],
        ["no granularity", (w) => rules(w, { slotGranularityMinutes: null })],
        ["no settings row", (w) => w.ctx.db.delete(practiceAppointmentSettings)],
      ];
      for (const [name, change] of cases) {
        const w = await setup();
        assert.equal(ready(await getBookingView(w.ctx, w.patientA.principal)).types.length, 1, "baseline is READY");
        await change(w);
        const view = await getBookingView(w.ctx, w.patientA.principal);
        assert.deepEqual([name, view.ok && view.state], [name, "NOT_CONFIGURED"]);
        const slots = await getBookableSlots(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId, dateLocal: "2026-08-17" });
        assert.equal(slots.ok, false, name);
        const days = await getNextAvailableDays(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId });
        assert.equal(days.ok, false, name);
      }
    });

    it("a future custom-hours day counts as configured even without weekday hours", async () => {
      const w = await setup();
      await w.ctx.db.delete(practiceHours);
      assert.equal((await getBookingView(w.ctx, w.patientA.principal)).ok && (await getBookingView(w.ctx, w.patientA.principal) as { state: string }).state, "NOT_CONFIGURED");
      await insertTestException(w.ctx, { psychologistUserId: w.psychologistUserId, kind: "CUSTOM_AVAILABILITY", localDate: "2026-08-18", opensLocal: "10:00", closesLocal: "11:00" });
      assert.equal(ready(await getBookingView(w.ctx, w.patientA.principal)).types.length, 1);
      const days = await getNextAvailableDays(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId });
      assert.deepEqual(days.ok && days.days.map((d) => d.date), ["2026-08-18"]);
    });
  });

  // ------------------------------------------------------------------ date limits, notice, empty states
  describe("booking window, notice and empty states", () => {
    it("derives min and max dates from the booking rules and explains dates outside them", async () => {
      const w = await setup();
      await rules(w, { minimumNoticeMinutes: 3 * 1440, maximumAdvanceDays: 5 });
      const view = ready(await getBookingView(w.ctx, w.patientA.principal));
      assert.equal(view.todayLocal, "2026-08-14");
      assert.deepEqual([view.types[0].minDate, view.types[0].maxDate], ["2026-08-17", "2026-08-19"]);
      assert.equal(view.timezone, "Asia/Kolkata");
      assert.match(view.timezoneLabel, /IST/);
      const type = w.appointmentTypePublicId;
      const soon = await getBookableSlots(w.ctx, w.patientA.principal, { appointmentTypePublicId: type, dateLocal: "2026-08-15" });
      assert.deepEqual(soon.ok && [soon.emptyReason, soon.slots.length], ["TOO_SOON", 0]);
      assert.match(soon.ok ? (soon.message ?? "") : "", /3 days.*2026-08-17/);
      const far = await getBookableSlots(w.ctx, w.patientA.principal, { appointmentTypePublicId: type, dateLocal: "2026-08-20" });
      assert.deepEqual(far.ok && far.emptyReason, "TOO_FAR");
      assert.match(far.ok ? (far.message ?? "") : "", /5 days.*2026-08-19/);
      const edge = await getBookableSlots(w.ctx, w.patientA.principal, { appointmentTypePublicId: type, dateLocal: "2026-08-17" });
      assert.equal(edge.ok && edge.slots.length > 0, true);
      if (edge.ok) assert.ok(edge.slots.every((slot) => new Date(slot.start).getTime() > w.ctx.now().getTime() + 3 * 86_400_000), "no slot inside the notice period");
      assert.equal((await getBookableSlots(w.ctx, w.patientA.principal, { appointmentTypePublicId: type, dateLocal: "2026-02-30" })).ok, false);
      assert.equal((await getBookableSlots(w.ctx, w.patientA.principal, { appointmentTypePublicId: "ATY-NOPE", dateLocal: "2026-08-17" })).ok, false);

      await rules(w, { minimumNoticeMinutes: null, maximumAdvanceDays: null });
      const open = ready(await getBookingView(w.ctx, w.patientA.principal));
      assert.deepEqual([open.types[0].minDate, open.types[0].maxDate], ["2026-08-14", "2027-08-14"], "no limit means today and a 365-day picker");
    });

    it("the booking itself enforces notice and window even when the client forges a time", async () => {
      const w = await setup();
      await rules(w, { minimumNoticeMinutes: 3 * 1440, maximumAdvanceDays: 5 });
      assert.equal((await submit(w, at(17, 10))).ok, false, "Monday 10:00 is inside the 3-day notice period");
      assert.equal((await submit(w, at(20, 10))).ok, false, "Thursday is beyond the 5-day window");
      assert.equal((await submit(w, at(14, 10))).ok, false, "in the past");
      assert.equal((await submit(w, at(18, 10))).ok, true, "a time inside the window is accepted");
      assert.equal(await rowCount(w), 1);
    });

    it("distinguishes a closed day from a fully booked day", async () => {
      const w = await setup();
      const closed = await getBookableSlots(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId, dateLocal: "2026-08-15" });
      assert.deepEqual(closed.ok && [closed.emptyReason, closed.slots.length], ["CLOSED", 0]);
      assert.match(closed.ok ? (closed.message ?? "") : "", /No appointments are offered/);
      await insertTestException(w.ctx, { psychologistUserId: w.psychologistUserId, kind: "CUSTOM_AVAILABILITY", localDate: "2026-08-18", opensLocal: "10:00", closesLocal: "10:30" });
      assert.equal((await submit(w, at(18, 10), w.patientB.principal)).ok, true);
      const full = await getBookableSlots(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId, dateLocal: "2026-08-18" });
      assert.deepEqual(full.ok && [full.emptyReason, full.slots.length], ["FULLY_BOOKED", 0]);
      assert.match(full.ok ? (full.message ?? "") : "", /taken/);
    });
  });

  // ------------------------------------------------------------------ next available days
  describe("next available days (server-side)", () => {
    it("lists ascending dates with times, skipping weekends, closures and fully booked days, within the window and the limit", async () => {
      const w = await setup();
      const next = async (extra: { limit?: number } = {}) => {
        const result = await getNextAvailableDays(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId, ...extra });
        assert.equal(result.ok, true);
        return result.ok ? result.days : [];
      };
      let days = await next();
      assert.deepEqual(days.map((d) => d.date), ["2026-08-14", "2026-08-17", "2026-08-18", "2026-08-19", "2026-08-20"]);
      assert.ok(days.every((d) => d.slotCount > 0 && d.firstStart));
      assert.ok(new Date(days[0].firstStart).getTime() > w.ctx.now().getTime(), "today's list starts after now");
      assert.deepEqual((await next({ limit: 2 })).map((d) => d.date), ["2026-08-14", "2026-08-17"]);

      await insertTestException(w.ctx, { psychologistUserId: w.psychologistUserId, kind: "FULL_DAY_CLOSURE", localDate: "2026-08-17" });
      days = await next();
      assert.deepEqual(days.map((d) => d.date), ["2026-08-14", "2026-08-18", "2026-08-19", "2026-08-20", "2026-08-21"]);

      await rules(w, { maximumAdvanceDays: 4 });
      assert.deepEqual((await next()).map((d) => d.date), ["2026-08-14", "2026-08-18"], "never beyond the booking window");

      await rules(w, { maximumAdvanceDays: 2, minimumNoticeMinutes: 2 * 1440 });
      const none = await getNextAvailableDays(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId });
      assert.deepEqual(none.ok && [none.days.length, /next two months/.test(none.message ?? "")], [0, true]);
    });

    it("skips a day once the last time on it is taken", async () => {
      const w = await setup();
      await insertTestException(w.ctx, { psychologistUserId: w.psychologistUserId, kind: "CUSTOM_AVAILABILITY", localDate: "2026-08-17", opensLocal: "10:00", closesLocal: "10:30" });
      let days = await getNextAvailableDays(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId, limit: 3 });
      assert.deepEqual(days.ok && days.days.map((d) => d.date), ["2026-08-14", "2026-08-17", "2026-08-18"]);
      assert.equal((await submit(w, at(17, 10), w.patientB.principal)).ok, true);
      days = await getNextAvailableDays(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId, limit: 3 });
      assert.deepEqual(days.ok && days.days.map((d) => d.date), ["2026-08-14", "2026-08-18", "2026-08-19"]);
    });
  });

  // ------------------------------------------------------------------ inactive type, stale availability
  describe("inactive types and stale availability", () => {
    it("an inactive type cannot be listed, shown slots for, or booked", async () => {
      const w = await setup();
      await w.ctx.db.update(appointmentTypes).set({ active: false });
      assert.equal((await getBookableSlots(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId, dateLocal: "2026-08-18" })).ok, false);
      const refused = await submit(w, at(18, 10));
      assert.equal(refused.ok, false);
      assert.equal(await rowCount(w), 0);
    });

    it("availability changed after the page loaded: closed day, deactivated type, changed length", async () => {
      const w = await setup();
      const p = w.psychologistPrincipal;
      const shown = await getBookableSlots(w.ctx, w.patientA.principal, { appointmentTypePublicId: w.appointmentTypePublicId, dateLocal: "2026-08-18" });
      assert.equal(shown.ok && shown.slots.length > 0, true);

      // 1. the psychologist closes the day after the patient saw its times
      const closed = await addAvailabilityException(w.ctx, { principal: p, exception: { kind: "FULL_DAY_CLOSURE", localDate: "2026-08-18" } });
      assert.equal(closed.ok, true);
      const staleClosed = await submit(w, at(18, 10));
      assert.equal(staleClosed.ok, false);
      assert.match(staleClosed.ok ? "" : staleClosed.message, /not available|no longer available|outside/i);
      assert.equal(await rowCount(w), 0);

      // 2. the type is deactivated
      assert.equal((await setAppointmentTypeActive(w.ctx, { principal: p, publicId: w.appointmentTypePublicId, active: false })).ok, true);
      assert.equal((await submit(w, at(19, 10))).ok, false);
      assert.equal((await setAppointmentTypeActive(w.ctx, { principal: p, publicId: w.appointmentTypePublicId, active: true })).ok, true);

      // 3. the length changes: the server uses the CURRENT length, not what was displayed
      const typeRow = (await w.ctx.db.select().from(appointmentTypes))[0];
      const saved = await saveAppointmentType(w.ctx, { principal: p, appointmentType: { publicId: typeRow.publicId, name: typeRow.name, description: typeRow.description, durationMinutes: 60, bufferBeforeMinutes: 0, bufferAfterMinutes: 10 } });
      assert.equal(saved.ok, true);
      const booked = await submit(w, at(19, 10));
      assert.equal(booked.ok, true);
      const [row] = await w.ctx.db.select().from(appointments);
      assert.equal((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000, 60);
    });

    it("a time taken by another patient before submission is refused with a helpful message and creates nothing", async () => {
      const w = await setup();
      assert.equal((await submit(w, at(18, 10), w.patientA.principal)).ok, true);
      const taken = await submit(w, at(18, 10), w.patientB.principal);
      assert.equal(taken.ok, false);
      assert.equal(taken.ok ? "" : taken.message, BOOKING_SAFE_MESSAGES.slotUnavailable);
      assert.equal(await rowCount(w), 1);
      // an overlapping start (inside the first booking's occupied range) is also refused
      assert.equal((await submit(w, at(18, 10, 15), w.patientB.principal)).ok, false);
    });
  });

  // ------------------------------------------------------------------ duplicates and concurrency
  describe("duplicate and concurrent submissions", () => {
    it("the same idempotency key creates one appointment, sequentially and concurrently", async () => {
      const w = await setup();
      const key = generateUuid();
      const first = await submit(w, at(18, 10), w.patientA.principal, key);
      const second = await submit(w, at(18, 10), w.patientA.principal, key);
      assert.equal(first.ok && second.ok, true);
      assert.equal(first.ok && second.ok && first.appointment.publicId === second.appointment.publicId, true);
      assert.equal(await rowCount(w), 1);

      const w2 = await setup();
      const key2 = generateUuid();
      const both = await Promise.all([submit(w2, at(19, 10), w2.patientA.principal, key2), submit(w2, at(19, 10), w2.patientA.principal, key2)]);
      assert.equal(await rowCount(w2), 1);
      const ids = new Set(both.filter((r) => r.ok).map((r) => (r.ok ? r.appointment.publicId : "")));
      assert.equal(ids.size, 1, "every successful response refers to the same appointment");
    });

    it("two patients racing for one time: exactly one wins; one patient with two keys gets one appointment", async () => {
      const w = await setup();
      const race = await Promise.all([submit(w, at(18, 11), w.patientA.principal), submit(w, at(18, 11), w.patientB.principal)]);
      assert.equal(race.filter((r) => r.ok).length, 1);
      assert.equal(await rowCount(w), 1);
      const loser = race.find((r) => !r.ok);
      assert.equal(loser && !loser.ok && loser.message, BOOKING_SAFE_MESSAGES.slotUnavailable);

      const w2 = await setup();
      const double = await Promise.all([submit(w2, at(18, 11), w2.patientA.principal, generateUuid()), submit(w2, at(18, 11), w2.patientA.principal, generateUuid())]);
      assert.equal(double.filter((r) => r.ok).length, 1);
      assert.equal(await rowCount(w2), 1);
    });

    it("a refused request keeps its key bound to that slot, so a different choice needs a fresh key (the form rotates it)", async () => {
      const w = await setup();
      assert.equal((await submit(w, at(18, 10), w.patientA.principal)).ok, true);
      const key = generateUuid();
      const refused = await submit(w, at(18, 10), w.patientB.principal, key);
      assert.equal(refused.ok, false);
      // the same key with a DIFFERENT slot is an idempotency conflict, not a booking (this is why the old single-key page trapped patients)
      const reused = await submit(w, at(18, 12), w.patientB.principal, key);
      assert.deepEqual([reused.ok, !reused.ok && reused.code], [false, "IDEMPOTENCY_CONFLICT"]);
      assert.equal(await rowCount(w), 1);
      // a fresh key for the new choice works
      const fresh = await submit(w, at(18, 12), w.patientB.principal, generateUuid());
      assert.equal(fresh.ok, true, JSON.stringify(fresh));
      assert.equal(await rowCount(w), 2);
    });
  });

  // ------------------------------------------------------------------ authorization, isolation, exposure
  describe("authorization and exposure", () => {
    it("only patients can use the view; nothing about other patients or internal configuration is returned", async () => {
      const w = await setup();
      await submit(w, at(18, 10), w.patientA.principal);
      const before = JSON.stringify(await w.ctx.db.select().from(appointments));
      const type = w.appointmentTypePublicId;
      for (const [who, principal, code] of [
        ["anonymous", null, "UNAUTHENTICATED"],
        ["psychologist", w.psychologistPrincipal, "FORBIDDEN"],
      ] as const) {
        const results = [
          await getBookingView(w.ctx, principal),
          await getBookableSlots(w.ctx, principal, { appointmentTypePublicId: type, dateLocal: "2026-08-18" }),
          await getNextAvailableDays(w.ctx, principal, { appointmentTypePublicId: type }),
        ];
        for (const result of results) assert.deepEqual([who, !result.ok && (result as { code: string }).code], [who, code]);
      }
      const asB = [
        await getBookingView(w.ctx, w.patientB.principal),
        await getBookableSlots(w.ctx, w.patientB.principal, { appointmentTypePublicId: type, dateLocal: "2026-08-18" }),
        await getNextAvailableDays(w.ctx, w.patientB.principal, { appointmentTypePublicId: type }),
      ];
      const text = JSON.stringify(asB);
      const [stored] = await w.ctx.db.select().from(appointments);
      for (const secret of [w.patientA.email, w.patientA.userId, w.psychologistUserId, stored.publicId, stored.id, "opensLocal", "closesLocal", "breaks", "practice_hours", "psychologist"]) {
        assert.equal(text.includes(secret), false, `leaked: ${secret}`);
      }
      const view = ready(asB[0] as BookingViewResult);
      assert.deepEqual(Object.keys(view.types[0]).sort(), ["durationMinutes", "maxDate", "minDate", "name", "publicId"]);
      assert.equal(JSON.stringify(await w.ctx.db.select().from(appointments)), before, "the view never changes any appointment");
    });
  });

  // ------------------------------------------------------------------ structure
  describe("structure", () => {
    const actions = readFileSync(join(process.cwd(), "src/app/patient/appointments/actions.ts"), "utf8");
    const form = readFileSync(join(process.cwd(), "src/components/appointments/PatientBookingForm.tsx"), "utf8");
    it("slot and next-day actions use the session principal and the rate limiter; the booking action takes no patient id", () => {
      for (const name of ["loadBookingSlotsAction", "loadNextAvailableDaysAction"]) {
        const start = actions.indexOf(`export async function ${name}(`);
        assert.ok(start > 0, name);
        assert.match(actions.slice(start, start + 500), /loadBookableSession\(\)[\s\S]*withinBrowseBudget\(loaded\)/, name);
      }
      const request = actions.slice(actions.indexOf("export async function requestAppointmentAction("), actions.indexOf("export async function requirePatientBookingSession"));
      assert.match(request, /principal: loaded\.principal/);
      assert.equal(/patientUserId|userId:\s*input/.test(request), false);
      assert.match(request, /requestAppointment\(/);
    });
    it("browsing times and next days has its own read-only rate limit, separate from the booking limit", () => {
      const start = actions.indexOf("async function withinBrowseBudget(");
      const body = actions.slice(start, actions.indexOf("/** Slots for one date"));
      assert.match(body, /appointment-browse:/);
      assert.match(body, /APPOINTMENT_RATE_LIMITS\.availabilityBrowse\.max/);
      assert.equal(/APPOINTMENT_RATE_LIMITS\.mutate/.test(body), false, "browsing must not consume the booking-mutation budget");
      const limits = readFileSync(join(process.cwd(), "src/lib/appointments/constants.ts"), "utf8");
      assert.match(limits, /availabilityBrowse: \{ max: 45/);
    });
    it("the form shows the time zone, limits the date picker, guards double submission and rotates the key after a refusal", () => {
      assert.match(form, /timezoneLabel/);
      assert.match(form, /min=\{type\.minDate\}/);
      assert.match(form, /max=\{type\.maxDate\}/);
      assert.match(form, /submitting\.current/);
      assert.match(form, /setKey\(newKey\(\)\)/);
      assert.match(form, /type="radio"/);
      assert.match(form, /role="alert"/);
    });
  });
});
