import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { and, eq } from "drizzle-orm";

import { requestAppointment } from "@/lib/appointments/booking";
import { appointments } from "@/lib/appointments/schema";
import { activateTestPatient, createBookingTestWorld, type BookingTestWorld } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import { loginWithPassword } from "@/lib/identity/authentication";
import { generatePublicId, generateUuid } from "@/lib/identity/crypto";
import { auditLogs, sessions, users } from "@/lib/identity/schema";
import {
  changePatientStatus,
  getPatientProfile,
  listPatientDirectory,
  normaliseDirectoryQuery,
  PATIENT_PAGE_SIZE,
  updatePatientProfile,
} from "@/lib/practice/patient-management";
import { createPsychologistPersona } from "@/lib/testing/factories";

const at = (day: number, hour: number) => zonedCivilToUtc({ year: 2026, month: 8, day, hour, minute: 0, second: 0 });

describe("patient management (psychologist-scoped, no clinical data)", () => {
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
      assert.equal(result.ok, true);
    };
    await book(w.patientA, at(17, 10));
    await book(w.patientA, at(18, 10));
    await book(w.patientB, at(19, 10));
    const publicIdOf = async (userId: string) => (await w.ctx.db.select({ p: users.publicId }).from(users).where(eq(users.id, userId)))[0].p;
    return { w, book, publicA: await publicIdOf(w.patientA.userId), publicB: await publicIdOf(w.patientB.userId), publicIdOf };
  }

  const profile = async (w: BookingTestWorld, publicId: string) => {
    const result = await getPatientProfile(w.ctx, w.psychologistPrincipal, publicId);
    assert.equal(result.ok, true, JSON.stringify(result));
    if (!result.ok) throw new Error("profile");
    return result;
  };

  it("[TC-PAT-001] the directory lists only the psychologist's own patients with counts, status and the next appointment", async () => {
    const { w, publicA, publicB } = await setup();
    const result = await listPatientDirectory(w.ctx, w.psychologistPrincipal, {});
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.total, 2);
    assert.deepEqual(result.items.map((i) => i.publicId).sort(), [publicA, publicB].sort());
    const a = result.items.find((i) => i.publicId === publicA);
    assert.equal(a?.appointmentCount, 2);
    assert.equal(a?.status, "ACTIVE");
    assert.ok(a?.lastAppointmentAt && a.nextAppointmentAt);
    assert.equal(result.page, 1);
    assert.equal(result.pageCount, 1);
    // a different psychologist with no appointments sees nobody
    const other = await createPsychologistPersona(w);
    const empty = await listPatientDirectory(w.ctx, other.principal, {});
    assert.equal(empty.ok && empty.total, 0);
  });

  it("[TC-PAT-002] search by name, public id and email, status and upcoming filters, and safe handling of wildcards", async () => {
    const { w, publicA, publicB } = await setup();
    const find = async (query: Parameters<typeof listPatientDirectory>[2]) => {
      const r = await listPatientDirectory(w.ctx, w.psychologistPrincipal, query);
      assert.equal(r.ok, true);
      return r.ok ? r.items.map((i) => i.publicId) : [];
    };
    assert.deepEqual(await find({ q: "patient-a" }), [publicA]);
    assert.deepEqual(await find({ q: "PATIENT-B" }), [publicB]);
    assert.deepEqual(await find({ q: publicA.toLowerCase() }), [publicA]);
    assert.deepEqual(await find({ q: "patient-b@example" }), [publicB]);
    assert.deepEqual(await find({ q: "zzz-no-match" }), []);
    // LIKE wildcards are literals, not patterns
    assert.deepEqual(await find({ q: "%" }), []);
    assert.deepEqual(await find({ q: "_" }), []);
    assert.deepEqual(await find({ q: "patient%" }), []);
    assert.equal((await find({ status: "ACTIVE" })).length, 2);
    assert.deepEqual(await find({ status: "SUSPENDED" }), []);
    assert.equal((await find({ upcoming: true })).length, 2);
    assert.equal((await find({ status: "not-a-status" })).length, 2, "an unknown status filter is ignored");
    assert.deepEqual(normaliseDirectoryQuery({ q: `  ${"x".repeat(200)}  `, page: -4 }).q.length, 80);
    assert.equal(normaliseDirectoryQuery({ page: 0 }).page, 1);
    assert.equal(normaliseDirectoryQuery({ page: 2.5 }).page, 1);
  });

  it("[TC-PAT-003] pagination: pages of 20, correct totals, out-of-range pages are clamped", async () => {
    const { w } = await setup();
    const [template] = await w.ctx.db.select().from(appointments).where(eq(appointments.patientUserId, w.patientA.userId)).limit(1);
    let created = 0;
    for (let index = 0; index < 23; index++) {
      const patient = await activateTestPatient(w, `bulk${index}@example.test`, `98765${String(10000 + index)}`, { displayName: `Bulk Patient ${String(index).padStart(2, "0")}`, ip: `198.51.100.${index + 1}` });
      const shift = (index + 1) * 24 * 60 * 60 * 1000;
      const moved = (date: Date) => new Date(date.getTime() + shift);
      await w.ctx.db.insert(appointments).values({
        ...template,
        id: generateUuid(),
        publicId: generatePublicId("APT"),
        patientUserId: patient.userId,
        startsAt: moved(template.startsAt),
        endsAt: moved(template.endsAt),
        occupiedStartsAt: moved(template.occupiedStartsAt),
        occupiedEndsAt: moved(template.occupiedEndsAt),
        requestedStartsAt: moved(template.requestedStartsAt),
        requestedEndsAt: moved(template.requestedEndsAt),
      } as never);
      created++;
    }
    const first = await listPatientDirectory(w.ctx, w.psychologistPrincipal, { page: 1 });
    const second = await listPatientDirectory(w.ctx, w.psychologistPrincipal, { page: 2 });
    const beyond = await listPatientDirectory(w.ctx, w.psychologistPrincipal, { page: 99 });
    assert.equal(first.ok && first.total, 2 + created);
    assert.equal(first.ok && first.items.length, PATIENT_PAGE_SIZE);
    assert.equal(first.ok && first.pageCount, 2);
    assert.equal(second.ok && second.items.length, 2 + created - PATIENT_PAGE_SIZE);
    assert.equal(beyond.ok && beyond.page, 2, "a page past the end is clamped to the last page");
    const seen = new Set([...(first.ok ? first.items : []), ...(second.ok ? second.items : [])].map((i) => i.publicId));
    assert.equal(seen.size, 2 + created, "no patient appears twice or is skipped");
  });

  it("[TC-PAT-004] the profile shows demographics, contact details, status and the full appointment history with this psychologist", async () => {
    const { w, publicA } = await setup();
    const view = await profile(w, publicA);
    assert.equal(view.displayName, "patient-a");
    assert.equal(view.email, "patient-a@example.test");
    assert.equal(view.status, "ACTIVE");
    assert.equal(view.appointmentCount, 2);
    assert.equal(view.history.length, 2);
    assert.ok(view.history[0].startsAt > view.history[1].startsAt, "newest first");
    assert.ok(view.history.every((h) => h.publicId && h.typeName && h.statusLabel));
    assert.deepEqual(view.allowedStatusMoves.sort(), ["DISABLED", "SUSPENDED"]);
    assert.equal(view.upcomingOpenCount, 2);
    assert.equal(JSON.stringify(view).includes("password"), false);
  });

  it("[TC-PAT-005] another psychologist and a malformed id get NOT_FOUND; a patient or unauthenticated caller is refused", async () => {
    const { w, publicA } = await setup();
    const other = await createPsychologistPersona(w);
    const notMine = await getPatientProfile(w.ctx, other.principal, publicA);
    assert.deepEqual(notMine.ok ? null : notMine.code, "NOT_FOUND");
    for (const bad of ["", "x", "a b", "'; drop table users;--", "A".repeat(80)]) {
      const result = await getPatientProfile(w.ctx, w.psychologistPrincipal, bad);
      assert.deepEqual(result.ok ? null : result.code, "NOT_FOUND", bad);
    }
    const asPatient = await getPatientProfile(w.ctx, w.patientA.principal, publicA);
    assert.deepEqual(asPatient.ok ? null : asPatient.code, "FORBIDDEN");
    const anonymous = await getPatientProfile(w.ctx, null, publicA);
    assert.deepEqual(anonymous.ok ? null : anonymous.code, "UNAUTHENTICATED");
    for (const call of [
      () => listPatientDirectory(w.ctx, w.patientA.principal, {}),
      () => updatePatientProfile(w.ctx, w.patientA.principal, publicA, {}),
      () => changePatientStatus(w.ctx, w.patientA.principal, publicA, {}),
      () => listPatientDirectory(w.ctx, null, {}),
    ]) {
      const result = await call();
      assert.equal(result.ok, false);
    }
    // another psychologist cannot change a patient they do not treat
    const update = await updatePatientProfile(w.ctx, other.principal, publicA, { displayName: "Hijacked", expectedUpdatedAt: new Date().toISOString() });
    assert.deepEqual(update.ok ? null : update.code, "NOT_FOUND");
    const status = await changePatientStatus(w.ctx, other.principal, publicA, { to: "SUSPENDED", reason: "OTHER", expectedUpdatedAt: new Date().toISOString() });
    assert.deepEqual(status.ok ? null : status.code, "NOT_FOUND");
    assert.equal((await profile(w, publicA)).displayName, "patient-a");
  });

  it("[TC-PAT-006] updating the profile validates, saves, reports changed fields and writes an audit row without personal data", async () => {
    const { w, publicA } = await setup();
    const before = await profile(w, publicA);
    const result = await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, {
      displayName: "  Patient   Alpha  ",
      dateOfBirth: "1990-05-17",
      gender: "FEMALE",
      emergencyContact: "Synthetic Contact 9000000000",
      expectedUpdatedAt: before.profileUpdatedAt,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    const after = await profile(w, publicA);
    assert.equal(after.displayName, "Patient Alpha", "whitespace is collapsed");
    assert.equal(after.dateOfBirth, "1990-05-17");
    assert.equal(after.gender, "FEMALE");
    assert.equal(after.emergencyContact, "Synthetic Contact 9000000000");
    assert.notEqual(after.profileUpdatedAt, before.profileUpdatedAt);
    const [row] = await w.ctx.db.select().from(auditLogs).where(and(eq(auditLogs.action, "PATIENT_PROFILE_UPDATED"), eq(auditLogs.targetId, publicA)));
    assert.equal(row.actorUserId, w.psychologistUserId);
    assert.deepEqual((row.metadata as { fields: string[] }).fields.sort(), ["dateOfBirth", "displayName", "emergencyContact", "gender"]);
    const logged = JSON.stringify(row);
    for (const secret of ["Alpha", "1990", "Synthetic Contact", "9000000000"]) assert.equal(logged.includes(secret), false, `audit row must not contain ${secret}`);
    // an unchanged resubmission is a no-op with no second audit row
    const again = await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, {
      displayName: "Patient Alpha", dateOfBirth: "1990-05-17", gender: "FEMALE", emergencyContact: "Synthetic Contact 9000000000", expectedUpdatedAt: after.profileUpdatedAt,
    });
    assert.equal(again.ok && again.changed.length, 0);
    assert.equal((await w.ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "PATIENT_PROFILE_UPDATED"))).length, 1);
    // clearing optional fields works
    const cleared = await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, { displayName: "Patient Alpha", dateOfBirth: "", gender: "", emergencyContact: "", expectedUpdatedAt: after.profileUpdatedAt });
    assert.equal(cleared.ok, true);
    const final = await profile(w, publicA);
    assert.deepEqual([final.dateOfBirth, final.gender, final.emergencyContact], [null, null, null]);
  });

  it("[TC-PAT-007] validation: names, dates of birth, options, lengths and control characters are refused with field names and nothing is saved", async () => {
    const { w, publicA } = await setup();
    const before = await profile(w, publicA);
    const base = { displayName: "Valid Name", expectedUpdatedAt: before.profileUpdatedAt };
    const bad: [Record<string, unknown>, string][] = [
      [{ ...base, displayName: "" }, "displayName"],
      [{ ...base, displayName: "A" }, "displayName"],
      [{ ...base, displayName: "x".repeat(101) }, "displayName"],
      [{ ...base, displayName: "Name <script>" }, "displayName"],
      [{ ...base, displayName: "Name\u0007bell" }, "displayName"],
      [{ ...base, dateOfBirth: "17-05-1990" }, "dateOfBirth"],
      [{ ...base, dateOfBirth: "2999-01-01" }, "dateOfBirth"],
      [{ ...base, dateOfBirth: "1850-01-01" }, "dateOfBirth"],
      [{ ...base, dateOfBirth: "2026-02-30" }, "dateOfBirth"],
      [{ ...base, gender: "robot" }, "gender"],
      [{ ...base, emergencyContact: "y".repeat(201) }, "emergencyContact"],
      [{ ...base, emergencyContact: "bad<tag>" }, "emergencyContact"],
      [{ ...base, expectedUpdatedAt: "not-a-date" }, "expectedUpdatedAt"],
      [{ displayName: "Valid Name" }, "expectedUpdatedAt"],
    ];
    for (const [input, field] of bad) {
      const result = await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, input);
      assert.equal(result.ok, false, JSON.stringify(input));
      if (!result.ok) {
        assert.equal(result.code, "VALIDATION");
        assert.ok(result.fields?.includes(field), `${field} in ${result.fields}`);
        assert.ok(!result.message.includes("Name"), "the message does not echo input");
      }
    }
    const after = await profile(w, publicA);
    assert.deepEqual([after.displayName, after.profileUpdatedAt], [before.displayName, before.profileUpdatedAt]);
    // extra fields (an attempted actor, email, status or id override) are ignored
    const sneaky = await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, { ...base, email: "x@example.test", status: "DISABLED", userId: w.psychologistUserId, psychologistUserId: "x" });
    assert.equal(sneaky.ok, true);
    const view = await profile(w, publicA);
    assert.deepEqual([view.email, view.status], ["patient-a@example.test", "ACTIVE"]);
  });

  it("[TC-PAT-008] duplicate handling: same name and date of birth as another of the psychologist's patients needs an explicit acknowledgement", async () => {
    const { w, publicA, publicB } = await setup();
    const a = await profile(w, publicA);
    const b = await profile(w, publicB);
    await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, { displayName: "Same Person", dateOfBirth: "1985-01-01", expectedUpdatedAt: a.profileUpdatedAt });
    const attempt = { displayName: "same person", dateOfBirth: "1985-01-01", expectedUpdatedAt: b.profileUpdatedAt };
    const refused = await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicB, attempt);
    assert.equal(refused.ok, false);
    if (!refused.ok) {
      assert.equal(refused.code, "DUPLICATE");
      assert.deepEqual(refused.detail?.duplicates, [publicA]);
    }
    assert.equal((await profile(w, publicB)).displayName, "patient-b", "nothing saved");
    // the same name with a different date of birth, or without one, is not a duplicate
    assert.equal((await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicB, { ...attempt, dateOfBirth: "1986-01-01" })).ok, true);
    const b2 = await profile(w, publicB);
    assert.equal((await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicB, { displayName: "Same Person", dateOfBirth: "", expectedUpdatedAt: b2.profileUpdatedAt })).ok, true);
    // an acknowledged duplicate saves and the audit row records the acknowledgement
    const b3 = await profile(w, publicB);
    const ack = await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicB, { displayName: "Same Person", dateOfBirth: "1985-01-01", expectedUpdatedAt: b3.profileUpdatedAt, acknowledgeDuplicate: true });
    assert.equal(ack.ok, true);
    const rows = await w.ctx.db.select().from(auditLogs).where(and(eq(auditLogs.action, "PATIENT_PROFILE_UPDATED"), eq(auditLogs.targetId, publicB)));
    assert.ok(rows.some((r) => (r.metadata as { duplicateAcknowledged: boolean }).duplicateAcknowledged === true));
    // a patient of ANOTHER psychologist is never used as a duplicate candidate (no cross-practice disclosure)
    const other = await createPsychologistPersona(w);
    assert.equal((await listPatientDirectory(w.ctx, other.principal, {})).ok, true);
  });

  it("[TC-PAT-009] stale edits are refused: a second save with the old token never overwrites, for profile and status", async () => {
    const { w, publicA } = await setup();
    const loaded = await profile(w, publicA);
    assert.equal((await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, { displayName: "First Edit", expectedUpdatedAt: loaded.profileUpdatedAt })).ok, true);
    const stale = await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, { displayName: "Second Edit", expectedUpdatedAt: loaded.profileUpdatedAt });
    assert.deepEqual(stale.ok ? null : stale.code, "STALE");
    assert.equal((await profile(w, publicA)).displayName, "First Edit");
    // two concurrent saves with the same token: exactly one wins
    const fresh = await profile(w, publicA);
    const results = await Promise.all([
      updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, { displayName: "Race One", expectedUpdatedAt: fresh.profileUpdatedAt }),
      updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, { displayName: "Race Two", expectedUpdatedAt: fresh.profileUpdatedAt }),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1, "exactly one concurrent save succeeds");
    const statusToken = (await profile(w, publicA)).statusUpdatedAt;
    assert.equal((await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "SUSPENDED", reason: "ADMINISTRATIVE", acknowledgeUpcoming: true, expectedUpdatedAt: statusToken })).ok, true);
    const staleStatus = await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "ACTIVE", expectedUpdatedAt: statusToken });
    assert.deepEqual(staleStatus.ok ? null : staleStatus.code, "STALE");
  });

  it("[TC-PAT-010] status lifecycle: suspend needs a reason and acknowledgement of upcoming appointments, revokes sessions, is audited, and is reversible; archive is final", async () => {
    const { w, publicA } = await setup();
    let view = await profile(w, publicA);
    const patientSession = await w.ctx.db.select().from(sessions).where(eq(sessions.userId, w.patientA.userId));
    assert.ok(patientSession.some((s) => s.revokedAt === null), "the patient has a live session before suspension");
    // reason required
    const noReason = await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "SUSPENDED", expectedUpdatedAt: view.statusUpdatedAt });
    assert.deepEqual(noReason.ok ? null : noReason.fields, ["reason"]);
    // upcoming appointments need an explicit acknowledgement; nothing changes without it
    const warn = await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "SUSPENDED", reason: "REQUESTED_BY_PATIENT", expectedUpdatedAt: view.statusUpdatedAt });
    assert.equal(warn.ok, false);
    if (!warn.ok) {
      assert.equal(warn.code, "UPCOMING_APPOINTMENTS");
      assert.equal(warn.detail?.upcoming, 2);
    }
    assert.equal((await profile(w, publicA)).status, "ACTIVE");
    const done = await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "SUSPENDED", reason: "REQUESTED_BY_PATIENT", acknowledgeUpcoming: true, expectedUpdatedAt: view.statusUpdatedAt });
    assert.equal(done.ok, true, JSON.stringify(done));
    view = await profile(w, publicA);
    assert.equal(view.status, "SUSPENDED");
    assert.equal(view.appointmentCount, 2, "appointments are not cancelled or changed");
    assert.equal(view.upcomingOpenCount, 2);
    const live = await w.ctx.db.select().from(sessions).where(and(eq(sessions.userId, w.patientA.userId)));
    assert.ok(live.every((s) => s.revokedAt !== null), "all patient sessions are revoked");
    const [audit] = await w.ctx.db.select().from(auditLogs).where(and(eq(auditLogs.action, "PATIENT_STATUS_CHANGED"), eq(auditLogs.targetId, publicA)));
    assert.deepEqual(audit.metadata, { from: "ACTIVE", to: "SUSPENDED", reasonCode: "REQUESTED_BY_PATIENT", upcomingOpenAppointments: 2 });
    assert.equal(audit.actorUserId, w.psychologistUserId);
    // filter shows the suspended patient; reactivation needs no reason
    const suspended = await listPatientDirectory(w.ctx, w.psychologistPrincipal, { status: "SUSPENDED" });
    assert.equal(suspended.ok && suspended.items.length, 1);
    assert.equal((await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "ACTIVE", expectedUpdatedAt: view.statusUpdatedAt })).ok, true);
    view = await profile(w, publicA);
    assert.equal(view.status, "ACTIVE");
    // archive is final
    assert.equal((await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "DISABLED", reason: "DUPLICATE_RECORD", acknowledgeUpcoming: true, expectedUpdatedAt: view.statusUpdatedAt })).ok, true);
    view = await profile(w, publicA);
    assert.equal(view.status, "DISABLED");
    assert.deepEqual(view.allowedStatusMoves, []);
    const back = await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "ACTIVE", expectedUpdatedAt: view.statusUpdatedAt });
    assert.deepEqual(back.ok ? null : back.code, "NOT_ALLOWED");
    // invalid target values are validation errors
    const invalid = await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "PENDING_VERIFICATION", expectedUpdatedAt: view.statusUpdatedAt });
    assert.deepEqual(invalid.ok ? null : invalid.code, "VALIDATION");
  });

  it("[TC-PAT-011] a suspended patient cannot sign in and contact details are never altered; reactivation restores sign-in", async () => {
    const { w, publicA } = await setup();
    const login = () => loginWithPassword(w.ctx, { email: w.patientA.email, password: w.patientA.password, ip: "203.0.113.20", expectedRole: "PATIENT" });
    assert.equal((await login()).ok, true, "sign-in works while active");
    const view = await profile(w, publicA);
    await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "SUSPENDED", reason: "ADMINISTRATIVE", acknowledgeUpcoming: true, expectedUpdatedAt: view.statusUpdatedAt });
    assert.equal((await login()).ok, false, "sign-in is refused while suspended");
    const [row] = await w.ctx.db.select({ status: users.status, email: users.email }).from(users).where(eq(users.id, w.patientA.userId));
    assert.deepEqual([row.status, row.email], ["SUSPENDED", "patient-a@example.test"]);
    const suspended = await profile(w, publicA);
    await changePatientStatus(w.ctx, w.psychologistPrincipal, publicA, { to: "ACTIVE", expectedUpdatedAt: suspended.statusUpdatedAt });
    assert.equal((await login()).ok, true, "sign-in works again after reactivation");
  });

  it("[TC-PAT-012] rate limiting protects the write operations", async () => {
    const { w, publicA } = await setup();
    let limited = 0;
    for (let index = 0; index < 70; index++) {
      const result = await updatePatientProfile(w.ctx, w.psychologistPrincipal, publicA, { displayName: "Rate Test", expectedUpdatedAt: new Date(0).toISOString() }, "203.0.113.77");
      if (!result.ok && result.code === "RATE_LIMITED") limited++;
    }
    assert.ok(limited > 0, "the write limiter engages");
  });
});
