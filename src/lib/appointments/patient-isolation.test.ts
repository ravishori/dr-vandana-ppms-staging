import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { requestAppointment } from "@/lib/appointments/booking";
import {
  acceptRescheduleAppointment,
  cancelAppointment,
  completeAppointment,
  confirmAppointment,
  declineRescheduleAppointment,
  markAppointmentNoShow,
  rejectAppointment,
  requestRescheduleAppointment,
  rescheduleAppointment,
} from "@/lib/appointments/lifecycle";
import {
  getPatientAppointmentDetail,
  listPatientAppointments,
  listPatientRescheduleSlots,
} from "@/lib/appointments/patient-portal";
import { getPracticeAppointmentDetail, listPracticeAppointments, listRescheduleSlots } from "@/lib/appointments/queries";
import { appointmentHistory, appointments } from "@/lib/appointments/schema";
import { createBookingTestWorld, type BookingTestWorld } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import { generateUuid } from "@/lib/identity/crypto";

const SLOT = zonedCivilToUtc({ year: 2026, month: 8, day: 17, hour: 10, minute: 0, second: 0 });
const OTHER = zonedCivilToUtc({ year: 2026, month: 8, day: 17, hour: 15, minute: 0, second: 0 });

describe("patient-to-patient appointment isolation (action, authorization and query level)", () => {
  const worlds: BookingTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length > 0) {
      await worlds.pop()?.close();
    }
  });

  async function setup() {
    const w = await createBookingTestWorld();
    worlds.push(w);
    const booked = await requestAppointment(w.ctx, {
      principal: w.patientA.principal,
      ipAddress: "203.0.113.50",
      appointmentTypePublicId: w.appointmentTypePublicId,
      requestedStart: SLOT.toISOString(),
      idempotencyKey: generateUuid(),
    });
    assert.equal(booked.ok, true);
    if (!booked.ok) {
      throw new Error("booking_failed");
    }
    return { w, publicId: booked.appointment.publicId };
  }

  async function snapshot(w: BookingTestWorld, publicId: string) {
    const [row] = await w.ctx.db.select().from(appointments).where(eq(appointments.publicId, publicId)).limit(1);
    const history = await w.ctx.db.select().from(appointmentHistory).where(eq(appointmentHistory.appointmentId, row.id));
    return { status: row.status, version: row.version, startsAt: row.startsAt.toISOString(), history: history.length };
  }

  it("another patient cannot read, list or mutate the appointment, and nothing about it appears in any result", async () => {
    const { w, publicId } = await setup();
    const before = await snapshot(w, publicId);
    const b = w.patientB.principal;
    const base = { principal: b, ipAddress: "203.0.113.51", publicId };

    const results: Record<string, unknown> = {
      detail: await getPatientAppointmentDetail(w.ctx, b, publicId),
      slots: await listPatientRescheduleSlots(w.ctx, b, { publicId, dateLocal: "2026-08-17" }),
      list: await listPatientAppointments(w.ctx, b, {}),
      cancel: await cancelAppointment(w.ctx, base),
      requestReschedule: await requestRescheduleAppointment(w.ctx, { ...base, requestedStart: OTHER.toISOString() }),
      acceptReschedule: await acceptRescheduleAppointment(w.ctx, base),
      declineReschedule: await declineRescheduleAppointment(w.ctx, base),
      confirm: await confirmAppointment(w.ctx, base),
      reject: await rejectAppointment(w.ctx, base),
      complete: await completeAppointment(w.ctx, base),
      noShow: await markAppointmentNoShow(w.ctx, base),
      reschedule: await rescheduleAppointment(w.ctx, { ...base, requestedStart: OTHER.toISOString() }),
      practiceList: await listPracticeAppointments(w.ctx, b, {}),
      practiceDetail: await getPracticeAppointmentDetail(w.ctx, b, publicId),
      practiceSlots: await listRescheduleSlots(w.ctx, b, { publicId, dateLocal: "2026-08-17" }),
    };

    // The patient's own list is empty, and every mutation or read of the other patient's appointment is refused.
    const list = results.list as { ok: boolean; total?: number; items?: unknown[] };
    assert.equal(list.ok, true);
    assert.equal(list.total, 0);
    for (const [name, result] of Object.entries(results)) {
      if (name === "list") continue;
      assert.equal((result as { ok: boolean }).ok, false, `${name} must be refused`);
    }

    // No result carries the other patient's identity, email, or appointment details (the caller's own echoed id is not data).
    const serialised = JSON.stringify(results);
    for (const secret of [w.patientA.email, w.patientA.userId, SLOT.toISOString(), "Test consultation"]) {
      assert.equal(serialised.includes(secret), false, `leaked: ${secret.slice(0, 6)}…`);
    }

    // Database state is untouched: no status change, version bump, time change or new history row.
    assert.deepEqual(await snapshot(w, publicId), before);
  });

  it("the refusal for another patient's reference is identical to the refusal for a nonexistent reference", async () => {
    const { w, publicId } = await setup();
    const real = await getPatientAppointmentDetail(w.ctx, w.patientB.principal, publicId);
    const fake = await getPatientAppointmentDetail(w.ctx, w.patientB.principal, "APT-ZZZZZZZZ");
    assert.deepEqual(real, fake);
  });

  it("the owner can still read their appointment (the denial is not a general failure)", async () => {
    const { w, publicId } = await setup();
    const own = await getPatientAppointmentDetail(w.ctx, w.patientA.principal, publicId);
    assert.equal(own.ok, true);
  });
});
