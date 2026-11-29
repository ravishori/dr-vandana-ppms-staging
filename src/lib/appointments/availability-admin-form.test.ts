import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import {
  addAvailabilityException,
  getAvailabilityConfig,
  saveBookingRules,
} from "@/lib/appointments/availability-admin";
import {
  buildAvailabilityChange,
  runAvailabilityForm,
  type AvailabilityFormKind,
  type FormActionState,
} from "@/lib/appointments/availability-admin-form";
import { requestAppointment } from "@/lib/appointments/booking";
import { confirmAppointment, requestRescheduleAppointment } from "@/lib/appointments/lifecycle";
import { appointments, appointmentHistory } from "@/lib/appointments/schema";
import { seedTestPracticeConfiguration } from "@/lib/appointments/seed";
import { createBookingTestWorld, type BookingTestWorld } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import { generateUuid } from "@/lib/identity/crypto";
import { loadPrincipal } from "@/lib/identity/principal";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { auditLogs } from "@/lib/identity/schema";
import { createSession, readSession } from "@/lib/identity/sessions";

const at = (day: number, hour: number) => zonedCivilToUtc({ year: 2026, month: 8, day, hour, minute: 0, second: 0 });
const fd = (values: Record<string, string>) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  return form;
};

describe("M14 S3 form layer and Server Action core", () => {
  const worlds: BookingTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length > 0) await worlds.pop()?.close();
  });

  async function setup() {
    const w = await createBookingTestWorld();
    worlds.push(w);
    return w;
  }
  const run = (w: BookingTestWorld, kind: AvailabilityFormKind, values: Record<string, string>, principal: AuthorizationPrincipal | null = w.psychologistPrincipal, ip = "198.51.100.7") =>
    runAvailabilityForm(w.ctx, principal, kind, fd(values), ip);

  async function config(w: BookingTestWorld, principal = w.psychologistPrincipal) {
    const result = await getAvailabilityConfig(w.ctx, principal);
    assert.equal(result.ok, true);
    return result as Extract<typeof result, { ok: true }>;
  }
  async function book(w: BookingTestWorld, start: Date, principal = w.patientA.principal) {
    const result = await requestAppointment(w.ctx, {
      principal,
      ipAddress: "203.0.113.50",
      appointmentTypePublicId: w.appointmentTypePublicId,
      requestedStart: start.toISOString(),
      idempotencyKey: generateUuid(),
    });
    assert.equal(result.ok, true);
    if (!result.ok) throw new Error("book_failed");
    return result.appointment.publicId;
  }
  async function appointmentSnapshot(w: BookingTestWorld) {
    const rows = (await w.ctx.db.select().from(appointments)).sort((a, b) => a.publicId.localeCompare(b.publicId));
    return JSON.stringify({ rows, history: (await w.ctx.db.select().from(appointmentHistory)).length });
  }
  const hoursForm = (day: { dayOfWeek: number; revision: string }, over: Record<string, string> = {}) => ({
    dayOfWeek: String(day.dayOfWeek),
    expectedRevision: day.revision,
    active: "on",
    opensLocal: "10:00",
    closesLocal: "18:00",
    breakStart0: "13:00",
    breakEnd0: "14:00",
    ...over,
  });

  // ------------------------------------------------------------------ parsing
  describe("form parsing", () => {
    it("builds exactly the documented fields, ignoring everything else (including any psychologist id)", () => {
      const built = buildAvailabilityChange("hours", fd({ ...hoursForm({ dayOfWeek: 1, revision: "r" }), psychologistUserId: generateUuid(), userId: "x", role: "ADMIN" }));
      assert.ok("change" in built);
      if ("change" in built) {
        assert.deepEqual(Object.keys(built.change).sort(), ["active", "breaks", "closesLocal", "dayOfWeek", "expectedRevision", "opensLocal", "type"]);
        assert.equal(JSON.stringify(built.change).includes("psychologist"), false);
      }
      const rules = buildAvailabilityChange("rules", fd({ expectedRevision: "r", slotGranularityMinutes: "15", minimumNoticeMinutes: "", maximumAdvanceDays: "30", cancellationMinimumNoticeMinutes: "60", psychologistUserId: generateUuid() }));
      assert.ok("change" in rules);
      if ("change" in rules) {
        assert.equal(rules.change.minimumNoticeMinutes, null);
        assert.equal(rules.change.maximumAdvanceDays, 30);
        assert.equal(JSON.stringify(rules.change).includes("psychologist"), false);
      }
    });

    it("converts an IST time-off period to UTC instants and refuses malformed or missing control fields", () => {
      const built = buildAvailabilityChange("exceptionAdd", fd({ kind: "UNAVAILABLE_PERIOD", startDate: "2026-08-25", startTime: "10:00", endDate: "2026-08-25", endTime: "12:30" }));
      assert.ok("change" in built);
      if ("change" in built) {
        assert.equal(built.change.startsAt, "2026-08-25T04:30:00.000Z");
        assert.equal(built.change.endsAt, "2026-08-25T07:00:00.000Z");
      }
      for (const [kind, values] of [
        ["exceptionAdd", { kind: "UNAVAILABLE_PERIOD", startDate: "2026-02-30", startTime: "10:00", endDate: "2026-08-25", endTime: "12:00" }],
        ["exceptionAdd", { kind: "UNAVAILABLE_PERIOD", startDate: "2026-08-25", startTime: "25:00", endDate: "2026-08-25", endTime: "12:00" }],
        ["exceptionAdd", { kind: "NOPE" }],
        ["hours", { dayOfWeek: "1", opensLocal: "10:00", closesLocal: "18:00" }], // no expectedRevision
        ["rules", { slotGranularityMinutes: "15" }],
        ["typeActive", { publicId: "ATY-ABCDEFGH", active: "true" }],
      ] as [AvailabilityFormKind, Record<string, string>][]) {
        const result = buildAvailabilityChange(kind, fd(values));
        assert.ok("error" in result, `${kind} ${JSON.stringify(values)}`);
      }
    });
  });

  // ------------------------------------------------------------------ authorization (negative matrix)
  describe("authorization of every action", () => {
    it("anonymous users and patients are refused for every form kind and nothing is written", async () => {
      const w = await setup();
      const cfg = await config(w);
      const forms: [AvailabilityFormKind, Record<string, string>][] = [
        ["hours", hoursForm(cfg.weeklyHours[0], { closesLocal: "12:00", breakStart0: "", breakEnd0: "" })],
        ["exceptionAdd", { kind: "FULL_DAY_CLOSURE", localDate: "2026-08-25" }],
        ["exceptionRemove", { exceptionId: generateUuid() }],
        ["rules", { expectedRevision: cfg.bookingRules.revision, slotGranularityMinutes: "30", minimumNoticeMinutes: "0", maximumAdvanceDays: "3", cancellationMinimumNoticeMinutes: "0" }],
        ["typeSave", { name: "New", description: "", durationMinutes: "30", bufferBeforeMinutes: "0", bufferAfterMinutes: "0" }],
        ["typeActive", { publicId: w.appointmentTypePublicId, expectedRevision: cfg.appointmentTypes[0].revision, active: "false" }],
      ];
      const before = JSON.stringify(await config(w));
      for (const [kind, values] of forms) {
        for (const [who, principal, expected] of [
          ["anonymous", null, "Please sign in to continue."],
          ["patient", w.patientA.principal, "You do not have access to that."],
        ] as const) {
          for (const intent of ["save", "preview"]) {
            const result = await run(w, kind, { ...values, intent }, principal);
            assert.equal(result.status, "error", `${kind} ${who} ${intent}`);
            assert.equal(result.message, expected, `${kind} ${who} ${intent}`);
          }
        }
      }
      assert.equal(JSON.stringify(await config(w)), before);
      assert.equal((await w.ctx.db.select().from(auditLogs)).filter((r) => /^(AVAILABILITY_(HOURS|EXCEPTION|RULES)|APPOINTMENT_TYPE_)/.test(r.action)).length, 0);
    });

    it("a client-supplied psychologist id has no effect: the session principal is always the actor", async () => {
      const w = await setup();
      const created = await provisionPrivilegedUser(w.ctx, { role: "PSYCHOLOGIST", email: "second-psy@example.test", password: "correct-horse-battery", displayName: "Second" });
      assert.equal(created.ok, true);
      if (!created.ok) return;
      const seeded = await seedTestPracticeConfiguration(w.ctx.db, created.userId, w.ctx.now());
      const session = await createSession(w.ctx, { userId: created.userId, roles: ["PSYCHOLOGIST"], ip: "203.0.113.10", mfaCompleted: true });
      const loaded = await readSession(w.ctx, session.token);
      assert.ok(loaded);
      const p2 = await loadPrincipal(w.ctx, loaded);

      const mine = await config(w);
      const before = JSON.stringify(mine);
      // P2 tries to act on P1's type by public id and by smuggling P1's user id in the form
      const result = await run(w, "typeSave", { publicId: w.appointmentTypePublicId, expectedRevision: mine.appointmentTypes[0].revision, name: "Hijack", description: "", durationMinutes: "30", bufferBeforeMinutes: "0", bufferAfterMinutes: "0", psychologistUserId: w.psychologistUserId }, p2, "198.51.100.8");
      assert.equal(result.status, "error");
      assert.equal(JSON.stringify(await config(w)), before);
      const own = await run(w, "exceptionAdd", { kind: "FULL_DAY_CLOSURE", localDate: "2026-08-25", psychologistUserId: w.psychologistUserId }, p2, "198.51.100.8");
      assert.equal(own.status, "ok");
      assert.equal((await config(w)).exceptions.length, 0, "P1 gained nothing");
      assert.equal((await config(w, p2)).exceptions.length, 1);
      assert.ok(seeded.appointmentTypePublicId);
    });
  });

  // ------------------------------------------------------------------ validation through the form layer
  describe("form validation and fixed messages", () => {
    it("rejects bad values with fixed text, names the fields, and never echoes the input", async () => {
      const w = await setup();
      const cfg = await config(w);
      const marker = "<script>alert('x')</script>";
      const bad = await run(w, "hours", hoursForm(cfg.weeklyHours[0], { opensLocal: "18:00", closesLocal: "10:00", note: marker }));
      assert.equal(bad.status, "error");
      assert.equal(bad.message, "Some values are not valid. Please check them and try again.");
      assert.ok(bad.fields?.includes("Closing time"));
      assert.equal(JSON.stringify(bad).includes("<script>"), false);
      const type = await run(w, "typeSave", { name: marker.repeat(10), description: "", durationMinutes: "3", bufferBeforeMinutes: "0", bufferAfterMinutes: "0" });
      assert.equal(type.status, "error");
      assert.ok(type.fields?.includes("Duration"));
      assert.equal(JSON.stringify(type).includes("<script>"), false);
      const breakBad = await run(w, "hours", hoursForm(cfg.weeklyHours[0], { breakStart0: "09:00", breakEnd0: "11:00" }));
      assert.ok(breakBad.fields?.includes("Breaks"));
      // nothing was stored (the marker text exists in no row)
      assert.equal(JSON.stringify(await config(w)).includes("<script>"), false);
    });
  });

  // ------------------------------------------------------------------ two-tab staleness and duplicates
  describe("stale two-tab updates and duplicate submissions", () => {
    it("a second tab holding an old revision is refused for hours, rules, type save and type active", async () => {
      const w = await setup();
      const tabA = await config(w);
      const tabB = await config(w);
      w.advanceMs(5_000);

      assert.equal((await run(w, "hours", hoursForm(tabA.weeklyHours[0], { closesLocal: "12:00", breakStart0: "", breakEnd0: "" }))).status, "ok");
      const staleHours = await run(w, "hours", hoursForm(tabB.weeklyHours[0], { closesLocal: "16:00" }));
      assert.equal(staleHours.status, "error");
      assert.equal(staleHours.message, "This was changed elsewhere. Please reload the page and try again.");
      assert.equal((await config(w)).weeklyHours[0].closesLocal, "12:00", "tab A's save is kept");

      const rules = (revision: string, advance: string) => ({ expectedRevision: revision, slotGranularityMinutes: "15", minimumNoticeMinutes: "0", maximumAdvanceDays: advance, cancellationMinimumNoticeMinutes: "0" });
      assert.equal((await run(w, "rules", rules(tabA.bookingRules.revision, "21"))).status, "ok");
      assert.equal((await run(w, "rules", rules(tabB.bookingRules.revision, "5"))).status, "error");
      assert.equal((await config(w)).bookingRules.maximumAdvanceDays, 21);

      const typeValues = (revision: string, name: string) => ({ publicId: w.appointmentTypePublicId, expectedRevision: revision, name, description: "", durationMinutes: "30", bufferBeforeMinutes: "0", bufferAfterMinutes: "10" });
      assert.equal((await run(w, "typeSave", typeValues(tabA.appointmentTypes[0].revision, "Renamed by A"))).status, "ok");
      assert.equal((await run(w, "typeSave", typeValues(tabB.appointmentTypes[0].revision, "Renamed by B"))).status, "error");
      assert.equal((await run(w, "typeActive", { publicId: w.appointmentTypePublicId, expectedRevision: tabB.appointmentTypes[0].revision, active: "false" })).status, "error");
      assert.equal((await config(w)).appointmentTypes[0].name, "Renamed by A");
      assert.equal((await config(w)).appointmentTypes[0].active, true);
    });

    it("a double submission of the same form is applied once", async () => {
      const w = await setup();
      const cfg = await config(w);
      w.advanceMs(5_000);
      const form = hoursForm(cfg.weeklyHours[2], { closesLocal: "15:00", breakStart0: "", breakEnd0: "" });
      const [first, second] = [await run(w, "hours", form), await run(w, "hours", form)];
      assert.deepEqual([first.status, second.status], ["ok", "error"]);
      assert.equal((await w.ctx.db.select().from(auditLogs)).filter((r) => r.action === "AVAILABILITY_HOURS_UPDATED").length, 1);
    });

    it("an identical exception or a type with an existing name is refused as a duplicate", async () => {
      const w = await setup();
      const custom = { kind: "CUSTOM_AVAILABILITY", localDate: "2026-08-25", opensLocal: "10:00", closesLocal: "12:00" };
      assert.equal((await run(w, "exceptionAdd", custom)).status, "ok");
      const again = await run(w, "exceptionAdd", custom);
      assert.deepEqual([again.status, again.message], ["error", "That entry already exists."]);
      assert.equal((await run(w, "exceptionAdd", { ...custom, closesLocal: "13:00" })).status, "ok", "a different window on the same date is a different entry");
      const period = { kind: "UNAVAILABLE_PERIOD", startDate: "2026-09-01", startTime: "10:00", endDate: "2026-09-01", endTime: "11:00" };
      assert.equal((await run(w, "exceptionAdd", period)).status, "ok");
      assert.equal((await run(w, "exceptionAdd", period)).message, "That entry already exists.");
      const type = { name: "Follow-up", description: "", durationMinutes: "30", bufferBeforeMinutes: "0", bufferAfterMinutes: "0" };
      assert.equal((await run(w, "typeSave", type)).status, "ok");
      assert.equal((await run(w, "typeSave", { ...type, name: "  follow-UP " })).message, "That entry already exists.");
      assert.equal((await config(w)).appointmentTypes.length, 2);
    });
  });

  // ------------------------------------------------------------------ conflict preview and acknowledgement
  describe("conflict preview and acknowledgement through the forms", () => {
    it("preview writes nothing, save needs the token, a stale token needs a fresh acknowledgement, appointments never change", async () => {
      const w = await setup();
      const first = await book(w, at(17, 10));
      const closure = { kind: "FULL_DAY_CLOSURE", localDate: "2026-08-17" };

      const preview = await run(w, "exceptionAdd", { ...closure, intent: "preview" });
      assert.equal(preview.status, "preview");
      assert.deepEqual(preview.conflicts?.map((c) => c.publicId), [first]);
      assert.equal((await config(w)).exceptions.length, 0);

      const second = await book(w, at(17, 11), w.patientB.principal);
      const afterSecondBooking = await appointmentSnapshot(w);
      const stale = await run(w, "exceptionAdd", { ...closure, intent: "save", acknowledgementToken: preview.token as string });
      assert.equal(stale.status, "conflict");
      assert.deepEqual(stale.conflicts?.map((c) => c.publicId).sort(), [first, second].sort());
      assert.notEqual(stale.token, preview.token);
      assert.equal((await config(w)).exceptions.length, 0);

      const saved = await run(w, "exceptionAdd", { ...closure, intent: "save", acknowledgementToken: stale.token as string });
      assert.equal(saved.status, "ok");
      assert.equal(saved.message, "Saved. The affected appointments were not changed.");
      assert.equal(await appointmentSnapshot(w), afterSecondBooking, "saving the closure did not touch any appointment or history row");
      const rows = await w.ctx.db.select().from(appointments);
      assert.equal(rows.every((r) => r.status === "PENDING"), true);
    });

    it("a pending reschedule proposal that would fall outside the new windows is reported, and left untouched", async () => {
      const w = await setup();
      const ref = await book(w, at(17, 10));
      assert.equal((await confirmAppointment(w.ctx, { principal: w.psychologistPrincipal, publicId: ref })).ok, true);
      const proposed = await requestRescheduleAppointment(w.ctx, { principal: w.patientA.principal, publicId: ref, requestedStart: at(19, 10).toISOString() });
      assert.equal(proposed.ok, true);
      const before = await appointmentSnapshot(w);

      // closing the proposed Wednesday (19th) does not touch the current Monday slot, but it endangers the proposal
      const result = await run(w, "exceptionAdd", { kind: "FULL_DAY_CLOSURE", localDate: "2026-08-19" });
      assert.equal(result.status, "conflict");
      assert.deepEqual(result.conflicts?.map((c) => [c.publicId, c.kind]), [[ref, "PROPOSED_TIME_OUTSIDE_WORKING_WINDOWS"]]);
      assert.equal(await appointmentSnapshot(w), before);
      const done = await run(w, "exceptionAdd", { kind: "FULL_DAY_CLOSURE", localDate: "2026-08-19", acknowledgementToken: result.token as string });
      assert.equal(done.status, "ok");
      assert.equal(await appointmentSnapshot(w), before, "the proposal and the appointment are unchanged");
    });
  });

  // ------------------------------------------------------------------ appointment types via forms
  describe("appointment-type modifications through the forms", () => {
    it("length and buffer changes need acknowledgement when bookings exist; new bookings use the new values; old ones are untouched", async () => {
      const w = await setup();
      const ref = await book(w, at(17, 10));
      const before = await appointmentSnapshot(w);
      const cfg = await config(w);
      const type = cfg.appointmentTypes.find((t) => t.publicId === w.appointmentTypePublicId) as NonNullable<(typeof cfg.appointmentTypes)[number]>;
      const values = (over: Record<string, string> = {}) => ({ publicId: type.publicId, expectedRevision: type.revision, name: type.name, description: type.description, durationMinutes: "45", bufferBeforeMinutes: "5", bufferAfterMinutes: "10", ...over });

      const first = await run(w, "typeSave", values());
      assert.equal(first.status, "conflict");
      assert.deepEqual(first.conflicts?.map((c) => [c.publicId, c.kind]).sort(), [[ref, "STORED_BUFFER_DIFFERS"], [ref, "STORED_LENGTH_DIFFERS"]].sort());
      assert.equal((await config(w)).appointmentTypes[0].durationMinutes, 30);
      const saved = await run(w, "typeSave", { ...values(), acknowledgementToken: first.token as string });
      assert.equal(saved.status, "ok");
      assert.equal((await config(w)).appointmentTypes[0].durationMinutes, 45);
      assert.equal(await appointmentSnapshot(w), before);

      const renamed = (await config(w)).appointmentTypes[0];
      const rename = await run(w, "typeSave", { publicId: type.publicId, expectedRevision: renamed.revision, name: "Renamed", description: "x", durationMinutes: "45", bufferBeforeMinutes: "5", bufferAfterMinutes: "10" });
      assert.equal(rename.status, "ok", "a rename that changes no length or buffer needs no acknowledgement");
    });
  });

  // ------------------------------------------------------------------ rate limiting
  describe("rate limiting", () => {
    it("limits configuration writes per user and per IP, after authorization, without affecting other users", async () => {
      const w = await setup();
      const rules = { slotGranularityMinutes: 15, minimumNoticeMinutes: 0, maximumAdvanceDays: 14, cancellationMinimumNoticeMinutes: 0 };
      // refused (unauthorised) calls do not consume the psychologist's budget
      for (let i = 0; i < 70; i += 1) {
        await saveBookingRules(w.ctx, { principal: w.patientA.principal, rules, ipAddress: "198.51.100.77" });
      }
      for (let i = 0; i < 60; i += 1) {
        const ok = await saveBookingRules(w.ctx, { principal: w.psychologistPrincipal, rules, ipAddress: `198.51.100.${i % 200}` });
        assert.equal(ok.ok, true, `write ${i + 1}`);
      }
      const limited = await saveBookingRules(w.ctx, { principal: w.psychologistPrincipal, rules, ipAddress: "198.51.100.250" });
      assert.deepEqual([limited.ok, (limited as { code?: string }).code], [false, "RATE_LIMITED"]);
      const viaForm = await run(w, "exceptionAdd", { kind: "FULL_DAY_CLOSURE", localDate: "2026-08-26" }, w.psychologistPrincipal, "198.51.100.251");
      assert.equal(viaForm.status, "error");
      assert.match(viaForm.message, /too many|try again|wait/i);
    });

    it("limits previews separately, and an IP over its limit is refused even for a fresh user budget", async () => {
      const w = await setup();
      let last: FormActionState | null = null;
      for (let i = 0; i < 121; i += 1) {
        last = await run(w, "exceptionAdd", { kind: "FULL_DAY_CLOSURE", localDate: "2026-08-26", intent: "preview" }, w.psychologistPrincipal, "198.51.100.9");
      }
      assert.equal(last?.status, "error");
      // writes are a different budget
      assert.equal((await run(w, "exceptionAdd", { kind: "FULL_DAY_CLOSURE", localDate: "2026-08-27" }, w.psychologistPrincipal, "198.51.100.10")).status, "ok");
    });
  });

  // ------------------------------------------------------------------ structure of the real Server Actions and page
  describe("Server Action and page structure", () => {
    const actions = readFileSync(join(process.cwd(), "src/app/psychologist/practice/availability/actions.ts"), "utf8");
    const page = readFileSync(join(process.cwd(), "src/app/psychologist/practice/availability/page.tsx"), "utf8");
    const form = readFileSync(join(process.cwd(), "src/lib/appointments/availability-admin-form.ts"), "utf8");

    it("every exported action validates the session itself and delegates to the authorizing service", () => {
      assert.match(actions, /^"use server";/);
      const exported = [...actions.matchAll(/export async function (\w+Action)\(form: FormData\)/g)].map((m) => m[1]);
      assert.deepEqual(exported.sort(), ["addAvailabilityExceptionAction", "removeAvailabilityExceptionAction", "saveAppointmentTypeAction", "saveBookingRulesAction", "saveWeeklyHoursAction", "setAppointmentTypeActiveAction"]);
      for (const name of exported) {
        const start = actions.indexOf(`export async function ${name}(`);
        assert.match(actions.slice(start, start + 200), /return run\("/, name);
      }
      const runBody = actions.slice(actions.indexOf("async function run("), actions.indexOf("export async function saveWeeklyHoursAction"));
      assert.ok(runBody.indexOf("loadAuthorizedPracticeSession()") < runBody.indexOf("runAvailabilityForm("));
      assert.match(runBody, /session\.principal/);
      assert.equal(/form\.get\(|formData\.get\(/.test(actions), false, "actions never read form fields themselves");
    });

    it("no psychologist id is ever read from a form, and the page is behind the session gate and in the navigation", () => {
      const readKeys = [...form.matchAll(/(?:text|whole)\(form, [`"]([^`"]+)[`"]\)/g)].map((m) => m[1]);
      assert.ok(readKeys.length > 10);
      assert.equal(readKeys.some((key) => /psychologist|user|owner|role|principal/i.test(key)), false, "no identity-like form field is ever read");
      assert.match(page, /requireAuthorizedPracticeSession\(\)/);
      assert.match(readFileSync(join(process.cwd(), "src/components/practice/PracticeNav.tsx"), "utf8"), /\/psychologist\/practice\/availability/);
    });
  });
});

void eq;
void addAvailabilityException;
