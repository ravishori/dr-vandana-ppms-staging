import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { requestAppointment } from "@/lib/appointments/booking";
import { createBookingTestWorld, type BookingTestWorld } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import { generateUuid } from "@/lib/identity/crypto";
import { users } from "@/lib/identity/schema";
import { runPatientForm } from "@/lib/practice/patient-form";
import { getPatientProfile } from "@/lib/practice/patient-management";

describe("patient form layer (browser FormData to service)", () => {
  const worlds: BookingTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length > 0) await worlds.pop()?.close();
  });

  async function setup() {
    const w = await createBookingTestWorld();
    worlds.push(w);
    const booked = await requestAppointment(w.ctx, {
      principal: w.patientA.principal,
      ipAddress: "203.0.113.50",
      appointmentTypePublicId: w.appointmentTypePublicId,
      requestedStart: zonedCivilToUtc({ year: 2026, month: 8, day: 17, hour: 10, minute: 0, second: 0 }).toISOString(),
      idempotencyKey: generateUuid(),
    });
    assert.equal(booked.ok, true);
    const [row] = await w.ctx.db.select({ p: users.publicId }).from(users).where(eq(users.id, w.patientA.userId));
    const view = await getPatientProfile(w.ctx, w.psychologistPrincipal, row.p);
    if (!view.ok) throw new Error("profile");
    return { w, publicId: row.p, view };
  }
  const form = (entries: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(entries)) data.set(key, value);
    return data;
  };

  it("[TC-PAT-013] a profile form saves, returns only fixed messages, and ignores actor, status and contact overrides", async () => {
    const { w, publicId, view } = await setup();
    const state = await runPatientForm(w.ctx, w.psychologistPrincipal, "profile", form({
      patientPublicId: publicId, displayName: "Form Edited", dateOfBirth: "1991-02-03", gender: "OTHER", emergencyContact: "", expectedUpdatedAt: view.profileUpdatedAt,
      status: "DISABLED", email: "attacker@example.test", psychologistUserId: "x", userId: "y",
    }));
    assert.deepEqual([state.status, state.message], ["ok", "Patient details saved."]);
    const after = await getPatientProfile(w.ctx, w.psychologistPrincipal, publicId);
    assert.ok(after.ok && after.displayName === "Form Edited" && after.status === "ACTIVE" && after.email === "patient-a@example.test");
    const invalid = await runPatientForm(w.ctx, w.psychologistPrincipal, "profile", form({ patientPublicId: publicId, displayName: "", expectedUpdatedAt: view.profileUpdatedAt }));
    assert.equal(invalid.status, "error");
    assert.ok(invalid.fields?.includes("displayName"));
    assert.ok(!JSON.stringify(invalid).includes(publicId), "no input is echoed");
  });

  it("[TC-PAT-013] a status form raises the upcoming-appointments conflict, then succeeds when acknowledged", async () => {
    const { w, publicId, view } = await setup();
    const base = { patientPublicId: publicId, to: "SUSPENDED", reason: "ADMINISTRATIVE", expectedUpdatedAt: view.statusUpdatedAt };
    const conflict = await runPatientForm(w.ctx, w.psychologistPrincipal, "status", form(base));
    assert.deepEqual([conflict.status, conflict.conflict, conflict.upcoming], ["conflict", "upcoming", 1]);
    const done = await runPatientForm(w.ctx, w.psychologistPrincipal, "status", form({ ...base, acknowledge: "yes" }));
    assert.equal(done.status, "ok");
    const missing = await runPatientForm(w.ctx, w.psychologistPrincipal, "status", form({ patientPublicId: publicId, to: "ACTIVE" }));
    assert.equal(missing.status, "error");
    const forbidden = await runPatientForm(w.ctx, w.patientA.principal, "status", form(base));
    assert.equal(forbidden.status, "error");
  });
});
