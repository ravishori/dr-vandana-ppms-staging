import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { getAvailabilityConfig } from "@/lib/appointments/availability-admin";
import { CLINICAL_PERMISSIONS } from "@/lib/identity/constants";
import { generateTestPassword } from "@/lib/testing/credentials";
import { anonymousSubmitter, createQaWorld, createPsychologistPersona, type QaWorld } from "@/lib/testing/factories";
import { PORTAL_PERSONAS } from "@/lib/testing/personas";

describe("QA-Foundation Q1 shared personas", () => {
  let world: QaWorld | undefined;
  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  it("creates the primary psychologist, patients, staff and administrator with generated credentials", async () => {
    world = await createQaWorld();
    assert.deepEqual(world.psychologistPrincipal.roles, ["PSYCHOLOGIST"]);
    assert.deepEqual(world.staff.principal.roles, ["STAFF"]);
    assert.deepEqual(world.administrator.principal.roles, ["SUPER_ADMIN"]);
    assert.equal(world.staff.email, PORTAL_PERSONAS.staff.email);
    assert.equal(world.staff.password, generateTestPassword(`account:${world.staff.email}`));
    assert.notEqual(world.staff.password, world.administrator.password);
    assert.match(world.staff.password, /^Tc-/);
  });

  it("staff holds only the two front-desk permissions and cannot reach practice configuration", async () => {
    world = await createQaWorld();
    assert.deepEqual([...world.staff.principal.permissions].sort(), ["VIEW_FRONTDESK_APPOINTMENTS", "VIEW_MESSAGE_STATUS"]);
    const result = await getAvailabilityConfig(world.ctx, world.staff.principal);
    assert.equal(result.ok, false);
  });

  it("administrator holds practice permissions only, never clinical, and is not a psychologist calendar owner", async () => {
    world = await createQaWorld();
    const permissions = world.administrator.principal.permissions;
    assert.ok(permissions.includes("MANAGE_APPOINTMENT_SETTINGS"));
    for (const clinical of CLINICAL_PERMISSIONS) assert.ok(!permissions.includes(clinical));
    assert.equal((await getAvailabilityConfig(world.ctx, world.administrator.principal)).ok, false, "availability is psychologist-scoped");
  });

  it("the anonymous public submitter has no principal and is refused", async () => {
    world = await createQaWorld();
    const anon = anonymousSubmitter();
    assert.equal(anon.principal, null);
    assert.equal(anon.honeypot, "");
    assert.notEqual(anon.idempotencyKey(), anon.idempotencyKey());
    assert.match(anon.ip(), /^(198\.51\.100|203\.0\.113)\./);
    assert.equal((await getAvailabilityConfig(world.ctx, null)).ok, false);
  });

  it("a second psychologist owns an isolated practice configuration", async () => {
    world = await createQaWorld();
    const other = await createPsychologistPersona(world);
    assert.ok(other.appointmentTypePublicId);
    assert.notEqual(other.userId, world.psychologistUserId);
    assert.notEqual(other.appointmentTypePublicId, world.appointmentTypePublicId);
    assert.equal((await getAvailabilityConfig(world.ctx, other.principal)).ok, true);
  });
});
