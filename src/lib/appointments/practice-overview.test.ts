import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { requestAppointment } from "@/lib/appointments/booking";
import { getPracticeOverview, listPracticePatients } from "@/lib/appointments/practice-overview";
import { createBookingTestWorld, type BookingTestWorld } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import { generateUuid } from "@/lib/identity/crypto";

const SLOT = zonedCivilToUtc({ year: 2026, month: 8, day: 17, hour: 10, minute: 0, second: 0 });

describe("practice dashboard and patients data", () => {
  const worlds: BookingTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length > 0) {
      await worlds.pop()?.close();
    }
  });

  async function booked() {
    const w = await createBookingTestWorld();
    worlds.push(w);
    const result = await requestAppointment(w.ctx, {
      principal: w.patientA.principal,
      ipAddress: "203.0.113.50",
      appointmentTypePublicId: w.appointmentTypePublicId,
      requestedStart: SLOT.toISOString(),
      idempotencyKey: generateUuid(),
    });
    assert.equal(result.ok, true);
    return w;
  }

  it("psychologist sees counts and only patients who booked with them", async () => {
    const w = await booked();
    const overview = await getPracticeOverview(w.ctx, w.psychologistPrincipal);
    assert.equal(overview.ok, true);
    if (overview.ok) {
      assert.equal(overview.pending, 1);
      assert.equal(overview.patients, 1);
    }
    const patients = await listPracticePatients(w.ctx, w.psychologistPrincipal);
    assert.equal(patients.ok, true);
    if (patients.ok) {
      assert.equal(patients.items.length, 1);
      assert.equal(patients.items[0].appointmentCount, 1);
      assert.deepEqual(Object.keys(patients.items[0]).sort(), [
        "appointmentCount",
        "displayName",
        "lastAppointmentAt",
        "publicId",
      ]);
    }
  });

  it("patients and anonymous callers are refused by the backend", async () => {
    const w = await booked();
    for (const principal of [w.patientA.principal, w.patientB.principal, null]) {
      assert.equal((await getPracticeOverview(w.ctx, principal)).ok, false);
      assert.equal((await listPracticePatients(w.ctx, principal)).ok, false);
    }
  });

  it("every practice page validates the session on the server", () => {
    const root = path.join(process.cwd(), "src/app/psychologist/practice");
    for (const page of ["page.tsx", "patients/page.tsx", "settings/page.tsx"]) {
      const file = path.join(root, page);
      assert.equal(existsSync(file), true, page);
      assert.match(readFileSync(file, "utf8"), /requireAuthorizedPracticeSession\(\)/, page);
    }
  });
});
