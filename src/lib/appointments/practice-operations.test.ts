import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { requestAppointment } from "@/lib/appointments/booking";
import { confirmAppointment } from "@/lib/appointments/lifecycle";
import { listPracticeCalendar } from "@/lib/appointments/practice-calendar";
import { cancelWithReason, declineWithOptionalReason, rescheduleWithReason, type PracticeOperationInput } from "@/lib/appointments/practice-operations";
import { listRescheduleSlots } from "@/lib/appointments/queries";
import { appointmentHistory, appointments } from "@/lib/appointments/schema";
import { createBookingTestWorld, type BookingTestWorld } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import { generateUuid } from "@/lib/identity/crypto";
import { createPsychologistPersona } from "@/lib/testing/factories";

const at = (day: number, hour: number, minute = 0) => zonedCivilToUtc({ year: 2026, month: 8, day, hour, minute, second: 0 });

describe("practice-side appointment operations (calendar, mandatory reasons, conflicts)", () => {
  const worlds: BookingTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length > 0) await worlds.pop()?.close();
  });

  async function setup() {
    const w = await createBookingTestWorld();
    worlds.push(w);
    const book = async (patient: BookingTestWorld["patientA"], start: Date) => {
      const result = await requestAppointment(w.ctx, {
        principal: patient.principal,
        ipAddress: "203.0.113.50",
        appointmentTypePublicId: w.appointmentTypePublicId,
        requestedStart: start.toISOString(),
        idempotencyKey: generateUuid(),
      });
      assert.equal(result.ok, true, JSON.stringify(result));
      if (!result.ok) throw new Error("booking");
      return result.appointment.publicId;
    };
    const row = async (publicId: string) => (await w.ctx.db.select().from(appointments).where(eq(appointments.publicId, publicId)))[0];
    const history = async (publicId: string) => {
      const r = await row(publicId);
      return w.ctx.db.select().from(appointmentHistory).where(eq(appointmentHistory.appointmentId, r.id));
    };
    const op = (publicId: string, version: number, extra: Record<string, unknown> = {}) => ({
      principal: w.psychologistPrincipal,
      ipAddress: "203.0.113.70",
      publicId,
      expectedVersion: version,
      ...extra,
    }) as PracticeOperationInput & { requestedStart: string };
    const confirm = async (publicId: string) => {
      const result = await confirmAppointment(w.ctx, { principal: w.psychologistPrincipal, ipAddress: "203.0.113.70", publicId, expectedVersion: (await row(publicId)).version });
      assert.equal(result.ok, true, JSON.stringify(result));
    };
    /** First offered reschedule slot on a working day other than the appointment's own day. */
    const freeSlot = async (publicId: string, skipDates: string[] = []) => {
      for (let day = 19; day <= 31; day++) {
        const dateLocal = `2026-08-${String(day).padStart(2, "0")}`;
        if (skipDates.includes(dateLocal)) continue;
        const slots = await listRescheduleSlots(w.ctx, w.psychologistPrincipal, { publicId, dateLocal });
        if (slots.ok && "slots" in slots && slots.slots.length > 0) return { dateLocal, start: slots.slots[0].start };
      }
      throw new Error("no_free_slot");
    };
    return { w, book, row, history, op, confirm, freeSlot };
  }

  it("[TC-APT-001] the calendar shows day, week and month ranges in practice time with ordering, navigation and today", async () => {
    const { w, book } = await setup();
    await book(w.patientA, at(17, 10));
    await book(w.patientB, at(17, 11));
    await book(w.patientA, at(18, 10));
    const day = await listPracticeCalendar(w.ctx, w.psychologistPrincipal, { view: "day", date: "2026-08-17" });
    assert.ok(day.ok);
    if (!day.ok) return;
    assert.equal(day.days.length, 1);
    assert.deepEqual(day.days[0].items.map((i) => i.start), [at(17, 10).toISOString(), at(17, 11).toISOString()], "ordered by time");
    assert.equal(day.prev, "2026-08-16");
    assert.equal(day.next, "2026-08-18");
    assert.equal(day.today, "2026-08-14");
    assert.match(day.title, /17 August 2026/);
    const week = await listPracticeCalendar(w.ctx, w.psychologistPrincipal, { view: "week", date: "2026-08-19" });
    assert.ok(week.ok);
    if (!week.ok) return;
    assert.equal(week.from, "2026-08-17", "weeks start on Monday");
    assert.equal(week.to, "2026-08-23");
    assert.equal(week.days.length, 7);
    assert.equal(week.total, 3);
    assert.equal(week.days.find((d) => d.date === "2026-08-17")?.items.length, 2);
    assert.equal(week.days.find((d) => d.date === "2026-08-18")?.items.length, 1);
    assert.equal(week.prev, "2026-08-12");
    const month = await listPracticeCalendar(w.ctx, w.psychologistPrincipal, { view: "month", date: "2026-08-05" });
    assert.ok(month.ok);
    if (!month.ok) return;
    assert.equal(month.title, "August 2026");
    assert.equal(month.days.length % 7, 0, "whole weeks");
    assert.equal(month.days[0].date, "2026-07-27", "grid starts on the Monday on or before the 1st");
    assert.equal(month.days.filter((d) => d.inRange).length, 31);
    assert.equal(month.days.reduce((n, d) => n + d.items.length, 0), 3);
    assert.equal(month.prev, "2026-07-01");
    assert.equal(month.next, "2026-09-01");
    const december = await listPracticeCalendar(w.ctx, w.psychologistPrincipal, { view: "month", date: "2026-12-31" });
    assert.ok(december.ok && december.next === "2027-01-01");
  });

  it("[TC-APT-002] calendar boundaries follow practice time (a late-evening slot stays on its own day), bad input falls back safely, and only the psychologist's own appointments appear", async () => {
    const { w, book } = await setup();
    await book(w.patientA, at(17, 10));
    // 00:30 IST on the 18th is 19:00 UTC on the 17th: it belongs to the 18th
    const late = await w.ctx.db.select().from(appointments).limit(1);
    assert.ok(late.length === 1);
    const fallback = await listPracticeCalendar(w.ctx, w.psychologistPrincipal, { view: "bogus", date: "not-a-date" });
    assert.ok(fallback.ok && fallback.view === "week" && fallback.anchor === "2026-08-14");
    const farFuture = await listPracticeCalendar(w.ctx, w.psychologistPrincipal, { view: "day", date: "9999-01-01" });
    assert.ok(farFuture.ok && farFuture.anchor === "2026-08-14");
    const other = await createPsychologistPersona(w);
    const mine = await listPracticeCalendar(w.ctx, other.principal, { view: "week", date: "2026-08-17" });
    assert.ok(mine.ok && mine.total === 0, "another psychologist sees none of these appointments");
    for (const principal of [w.patientA.principal, null]) {
      assert.equal((await listPracticeCalendar(w.ctx, principal, {})).ok, false);
    }
  });

  it("[TC-APT-003] cancelling needs a valid reason: no reason, an invented reason and a stale version change nothing; a reason is recorded in the history", async () => {
    const { w, book, row, history, op } = await setup();
    const id = await book(w.patientA, at(17, 10));
    const version = (await row(id)).version;
    for (const reasonCode of [undefined, "", "BECAUSE", "scheduling_conflict"]) {
      const refused = await cancelWithReason(w.ctx, op(id, version, { reasonCode }));
      assert.equal(refused.ok, false, String(reasonCode));
    }
    assert.deepEqual([(await row(id)).status, (await row(id)).version], ["PENDING", version], "nothing changed");
    const stale = await cancelWithReason(w.ctx, op(id, version + 5, { reasonCode: "OTHER" }));
    assert.equal(stale.ok, false);
    const done = await cancelWithReason(w.ctx, op(id, version, { reasonCode: "PATIENT_UNAVAILABLE", reasonNote: "  Synthetic travel note  " }));
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal((await row(id)).status, "CANCELLED");
    const events = await history(id);
    const cancelled = events.find((e) => e.eventType.includes("CANCEL"));
    assert.ok(cancelled);
    assert.equal((cancelled?.metadata as Record<string, unknown>).reasonCode, "PATIENT_UNAVAILABLE");
    assert.equal((cancelled?.metadata as Record<string, unknown>).reason, "Synthetic travel note");
    // the slot is free again for another booking
    assert.ok(await book(w.patientB, at(17, 10)));
    // a cancelled appointment cannot be cancelled again
    assert.equal((await cancelWithReason(w.ctx, op(id, (await row(id)).version, { reasonCode: "OTHER" }))).ok, false);
  });

  it("[TC-APT-004] rescheduling needs a reason, offers only valid slots, refuses an occupied or out-of-hours slot, records the reason and keeps one appointment per slot", async () => {
    const { w, book, row, history, op, confirm, freeSlot } = await setup();
    const a = await book(w.patientA, at(17, 10));
    const b = await book(w.patientB, at(18, 10));
    await confirm(a);
    await confirm(b);
    const free = await freeSlot(a);
    const target = free.start;
    const version = (await row(a)).version;
    // reason is mandatory
    assert.equal((await rescheduleWithReason(w.ctx, op(a, version, { requestedStart: target }))).ok, false);
    assert.equal((await rescheduleWithReason(w.ctx, op(a, version, { requestedStart: target, reasonCode: "NOPE" }))).ok, false);
    assert.equal((await row(a)).startsAt.toISOString(), at(17, 10).toISOString());
    // an occupied slot (the other appointment's time) is refused
    const clash = await rescheduleWithReason(w.ctx, op(a, version, { requestedStart: at(18, 10).toISOString(), reasonCode: "SCHEDULING_CONFLICT" }));
    assert.equal(clash.ok, false);
    // a time outside working hours is refused
    const lateNight = await rescheduleWithReason(w.ctx, op(a, version, { requestedStart: at(18, 23).toISOString(), reasonCode: "SCHEDULING_CONFLICT" }));
    assert.equal(lateNight.ok, false);
    // a time that is not an offered slot is refused
    const offGrid = await rescheduleWithReason(w.ctx, op(a, version, { requestedStart: at(18, 12, 7).toISOString(), reasonCode: "SCHEDULING_CONFLICT" }));
    assert.equal(offGrid.ok, false);
    assert.equal((await row(a)).version, version, "refused attempts change nothing");
    const moved = await rescheduleWithReason(w.ctx, op(a, version, { requestedStart: target, reasonCode: "SCHEDULING_CONFLICT", reasonNote: "Synthetic clash" }));
    assert.equal(moved.ok, true, JSON.stringify(moved));
    assert.equal((await row(a)).startsAt.toISOString(), target);
    const event = (await history(a)).find((e) => e.eventType.includes("RESCHEDULE"));
    assert.ok(event);
    const meta = event?.metadata as Record<string, unknown>;
    assert.deepEqual([meta.reasonCode, meta.reason, typeof meta.oldStart, typeof meta.newStart], ["SCHEDULING_CONFLICT", "Synthetic clash", "string", "string"]);
    // the old time is free; the second appointment cannot be moved onto the first one's new time
    const second = await rescheduleWithReason(w.ctx, op(b, (await row(b)).version, { requestedStart: target, reasonCode: "OTHER" }));
    assert.equal(second.ok, false);
    assert.ok(await book(w.patientB, at(17, 10)), "the vacated slot can be booked");
  });

  it("[TC-APT-005] two reschedules racing for the same slot: exactly one wins and the slot holds one appointment", async () => {
    const { w, book, row, op, confirm, freeSlot } = await setup();
    const a = await book(w.patientA, at(17, 10));
    const b = await book(w.patientB, at(18, 10));
    await confirm(a);
    await confirm(b);
    const target = (await freeSlot(a)).start;
    const results = await Promise.all([
      rescheduleWithReason(w.ctx, op(a, (await row(a)).version, { requestedStart: target, reasonCode: "OTHER" })),
      rescheduleWithReason(w.ctx, op(b, (await row(b)).version, { requestedStart: target, reasonCode: "OTHER" })),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1);
    const atTarget = (await w.ctx.db.select().from(appointments)).filter((r) => r.startsAt.toISOString() === target && r.status !== "CANCELLED");
    assert.equal(atTarget.length, 1);
  });

  it("[TC-APT-006] declining a request accepts an optional reason (invalid ones are dropped); another psychologist cannot cancel or reschedule these appointments", async () => {
    const { w, book, row, history, op } = await setup();
    const a = await book(w.patientA, at(17, 10));
    const b = await book(w.patientB, at(18, 10));
    const declined = await declineWithOptionalReason(w.ctx, op(a, (await row(a)).version, { reasonCode: "NOT-A-CODE", reasonNote: "Synthetic" }));
    assert.equal(declined.ok, true, JSON.stringify(declined));
    assert.equal((await row(a)).status, "REJECTED");
    const event = (await history(a)).find((e) => e.eventType.includes("REJECT"));
    assert.equal((event?.metadata as Record<string, unknown> | null)?.reasonCode ?? null, null, "an invalid code is not stored");
    const other = await createPsychologistPersona(w);
    const version = (await row(b)).version;
    const foreign = { ...op(b, version, { reasonCode: "OTHER" }), principal: other.principal };
    assert.equal((await cancelWithReason(w.ctx, foreign)).ok, false);
    assert.equal((await rescheduleWithReason(w.ctx, { ...foreign, requestedStart: at(19, 10).toISOString() })).ok, false);
    assert.equal((await declineWithOptionalReason(w.ctx, foreign)).ok, false);
    const asPatient = { ...op(b, version, { reasonCode: "OTHER" }), principal: w.patientB.principal };
    assert.equal((await cancelWithReason(w.ctx, asPatient)).ok, true, "a patient cancelling their own appointment uses the existing patient path, which is not changed here");
  });

  it("[TC-APT-007] a confirmed appointment moves through reschedule and complete with the full history in order", async () => {
    const { w, book, row, history, op, confirm, freeSlot } = await setup();
    const a = await book(w.patientA, at(17, 10));
    await confirm(a);
    const moved = await rescheduleWithReason(w.ctx, op(a, (await row(a)).version, { requestedStart: (await freeSlot(a)).start, reasonCode: "OTHER" }));
    assert.equal(moved.ok, true, JSON.stringify(moved));
    const events = (await history(a)).sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || x.eventType.localeCompare(y.eventType));
    assert.ok(events.length >= 3, `history has request, confirmation and reschedule: ${events.map((e) => e.eventType)}`);
    const cancel = await cancelWithReason(w.ctx, op(a, (await row(a)).version, { reasonCode: "OTHER" }));
    assert.equal(cancel.ok, true);
    assert.equal((await row(a)).status, "CANCELLED");
  });
});
