import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { requestAppointment } from "@/lib/appointments/booking";
import { cancelAppointment, confirmAppointment, rejectAppointment, rescheduleAppointment } from "@/lib/appointments/lifecycle";
import { cancelWithReason } from "@/lib/appointments/practice-operations";
import { listRescheduleSlots } from "@/lib/appointments/queries";
import { appointmentNotificationAttempts, appointmentNotificationDeliveries, appointmentNotificationOutbox, appointments } from "@/lib/appointments/schema";
import { createBookingTestWorld, type BookingTestWorld } from "@/lib/appointments/test-support";
import { zonedCivilToUtc } from "@/lib/appointments/timezone";
import { generateUuid } from "@/lib/identity/crypto";
import { users } from "@/lib/identity/schema";
import { createStaticConsentReader } from "@/lib/notifications/consent";
import { TEST_NOTIFICATION_SETTINGS } from "@/lib/notifications/constants";
import { isEventStillCurrent, processNotificationBatch, type NotificationDispatcherDeps } from "@/lib/notifications/dispatcher";
import { createRecordingEmailSender, createScriptedEmailSender, type ClassifiedEmailSender } from "@/lib/notifications/email-adapter";
import { getNotificationOverview } from "@/lib/notifications/overview";
import { enqueueDueReminders, reminderEventId } from "@/lib/notifications/reminders";
import { createTestWhatsAppService } from "@/lib/notifications/whatsapp";
import { createPsychologistPersona } from "@/lib/testing/factories";

const at = (day: number, hour: number) => zonedCivilToUtc({ year: 2026, month: 8, day, hour, minute: 0, second: 0 });
const SENSITIVE = /otp|password|mfa|diagnos|symptom|clinical|assessment|treatment|depress|anxiety|Synthetic private/i;

describe("appointment communication workflow (outbox, dispatcher, reminders, visibility)", () => {
  const worlds: BookingTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length > 0) await worlds.pop()?.close();
  });

  async function setup() {
    const w = await createBookingTestWorld();
    worlds.push(w);
    const deps = (email: ClassifiedEmailSender = createRecordingEmailSender()): NotificationDispatcherDeps => ({
      db: w.ctx.db,
      now: w.ctx.now,
      email,
      whatsapp: createTestWhatsAppService(),
      consent: createStaticConsentReader(false),
      settings: { ...TEST_NOTIFICATION_SETTINGS, backoffMs: [0, 0, 0, 0, 0] },
      nodeEnv: "test",
      auditCtx: w.ctx,
      whatsappDispatchEnabled: false,
    });
    const book = async (start = at(17, 10), patient = w.patientA) => {
      const result = await requestAppointment(w.ctx, { principal: patient.principal, ipAddress: "203.0.113.50", appointmentTypePublicId: w.appointmentTypePublicId, requestedStart: start.toISOString(), idempotencyKey: generateUuid() });
      assert.equal(result.ok, true, JSON.stringify(result));
      if (!result.ok) throw new Error("booking");
      return result.appointment.publicId;
    };
    const row = async (publicId: string) => (await w.ctx.db.select().from(appointments).where(eq(appointments.publicId, publicId)))[0];
    const op = (publicId: string, version: number, extra: Record<string, unknown> = {}) => ({ principal: w.psychologistPrincipal, ipAddress: "203.0.113.70", publicId, expectedVersion: version, ...extra });
    const confirm = async (publicId: string) => {
      const r = await confirmAppointment(w.ctx, op(publicId, (await row(publicId)).version) as never);
      assert.equal(r.ok, true, JSON.stringify(r));
    };
    const patientMail = (email: ReturnType<typeof createRecordingEmailSender>) => email.sent.filter((m) => m.to === w.patientA.email);
    return { w, deps, book, row, op, confirm, patientMail };
  }

  it("[TC-NTF-001] every patient event produces a compassionate, correct email: IST, date and time, practice contact, no sensitive content, generic subject", async () => {
    const { w, deps, book, row, op, confirm, patientMail } = await setup();
    const email = createRecordingEmailSender();
    const a = await book(at(17, 10));
    await processNotificationBatch(deps(email));
    await confirm(a);
    await processNotificationBatch(deps(email));
    const slots = await listRescheduleSlots(w.ctx, w.psychologistPrincipal, { publicId: a, dateLocal: "2026-08-24" });
    if (!slots.ok || !("slots" in slots)) throw new Error("slots");
    const moved = await rescheduleAppointment(w.ctx, op(a, (await row(a)).version, { requestedStart: slots.slots[0].start, reasonCode: "OTHER", reasonNote: "Synthetic private reason" }) as never);
    assert.equal(moved.ok, true, JSON.stringify(moved));
    await processNotificationBatch(deps(email));
    const cancelled = await cancelWithReason(w.ctx, op(a, (await row(a)).version, { reasonCode: "OTHER", reasonNote: "Synthetic private cancellation note" }) as never);
    assert.equal(cancelled.ok, true);
    await processNotificationBatch(deps(email));
    const b = await book(at(18, 10));
    const rejected = await rejectAppointment(w.ctx, op(b, (await row(b)).version, { reasonCode: "OTHER", reasonNote: "Synthetic private decline note" }) as never);
    assert.equal(rejected.ok, true);
    await processNotificationBatch(deps(email));

    const mails = patientMail(email);
    const bodies = mails.map((m) => m.text);
    const find = (re: RegExp) => bodies.find((text) => re.test(text)) ?? "";
    const requested = find(/has been recorded/);
    const confirmed = find(/has been confirmed/);
    const rescheduled = find(/time has been changed/);
    const cancelledMail = find(/has been cancelled/);
    const declined = find(/could not be accepted/);
    for (const [name, text] of Object.entries({ requested, confirmed, rescheduled, cancelledMail, declined })) {
      assert.ok(text, `${name} email exists`);
      assert.match(text, /^Dear /, `${name}: greeting`);
      assert.match(text, /\+91 93223 69829/, `${name}: practice phone`);
      assert.match(text, /Dr\.VandanaPsychologist@gmail\.com/i, `${name}: practice email`);
      assert.match(text, /Dr\. Vandana Rajiv Chaudhary/, `${name}: practice name`);
      assert.doesNotMatch(text, SENSITIVE, `${name}: no sensitive content`);
    }
    assert.match(requested, /not yet a confirmation/);
    assert.doesNotMatch(requested, /has been confirmed/, "a request is never described as confirmed");
    for (const text of [requested, confirmed, rescheduled]) assert.match(text, /Time: \d{2}:\d{2} \(IST, Indian Standard Time\)/);
    assert.match(confirmed, /17 August 2026/);
    assert.match(confirmed, /Time: 10:00 /);
    assert.match(rescheduled, /24 August 2026/);
    assert.match(confirmed, /arrive a few minutes early/);
    assert.match(cancelledMail, /24 August 2026 at 10:00/, "the cancelled time is the current (rescheduled) time");
    assert.doesNotMatch(declined, /because|reason/i, "declining never explains or exposes the practice's reason");
    assert.ok(mails.every((m) => m.subject === "Appointment update from Dr. Vandana"), "one generic subject");
    assert.ok(!JSON.stringify(email.sent).includes("Synthetic private"), "reasons and notes written by the practice are never emailed");
  });

  it("[TC-NTF-002] a confirmation is never sent for an unconfirmed request, and a message is skipped when the appointment moved on before sending", async () => {
    const { w, deps, book, op, row, confirm, patientMail } = await setup();
    const email = createRecordingEmailSender();
    const a = await book(at(17, 10));
    await processNotificationBatch(deps(email));
    assert.equal(patientMail(email).filter((m) => /has been confirmed/.test(m.text)).length, 0, "no confirmation for an unconfirmed request");
    // confirmed then cancelled BEFORE the confirmation is sent: the confirmation must not go out
    await confirm(a);
    const cancelled = await cancelAppointment(w.ctx, op(a, (await row(a)).version, { reasonCode: "OTHER" }) as never);
    assert.equal(cancelled.ok, true);
    await processNotificationBatch(deps(email));
    const mails = patientMail(email);
    assert.equal(mails.filter((m) => /has been confirmed/.test(m.text)).length, 0, "the stale confirmation was not sent");
    assert.equal(mails.filter((m) => /has been cancelled/.test(m.text)).length, 1);
    const skipped = (await w.ctx.db.select().from(appointmentNotificationDeliveries)).filter((d) => d.status === "SKIPPED");
    assert.ok(skipped.some((d) => d.lastErrorCode === "POLICY_SKIPPED"));
    // rule table
    const now = new Date("2026-08-14T09:00:00Z");
    const ctx = { status: "CONFIRMED", startsAt: new Date("2026-08-15T05:00:00Z") };
    assert.equal(isEventStillCurrent("AppointmentConfirmed", ctx, null, now), true);
    assert.equal(isEventStillCurrent("AppointmentConfirmed", { ...ctx, status: "PENDING" }, null, now), false);
    assert.equal(isEventStillCurrent("AppointmentCancelled", { ...ctx, status: "CONFIRMED" }, null, now), false);
    assert.equal(isEventStillCurrent("AppointmentRequested", { ...ctx, status: "CANCELLED" }, null, now), true);
    assert.equal(isEventStillCurrent("AppointmentReminder", ctx, { startsAt: "2026-08-15T05:00:00.000Z" }, now), true);
    assert.equal(isEventStillCurrent("AppointmentReminder", ctx, { startsAt: "2026-08-15T06:00:00.000Z" }, now), false, "moved");
    assert.equal(isEventStillCurrent("AppointmentReminder", { ...ctx, startsAt: new Date("2026-08-14T08:00:00Z") }, null, now), false, "already past");
  });

  it("[TC-NTF-003] reminders: planned only for confirmed appointments inside the window, once per start time, sent once, new time gets a new reminder, cancelled ones are not reminded", async () => {
    const { w, deps, book, row, op, confirm, patientMail } = await setup();
    const email = createRecordingEmailSender();
    const soon = await book(at(17, 10)); // ctx.now is 14 Aug 09:00 UTC, so 17 Aug is outside a 24 h window
    await confirm(soon);
    const none = await enqueueDueReminders(w.ctx, { windowHours: 24 });
    assert.deepEqual(none, { considered: 0, planned: 0 });
    const first = await enqueueDueReminders(w.ctx, { windowHours: 24 * 4 });
    assert.deepEqual(first, { considered: 1, planned: 1 });
    const again = await enqueueDueReminders(w.ctx, { windowHours: 24 * 4 });
    assert.deepEqual(again, { considered: 1, planned: 0 }, "planning twice never duplicates");
    const unconfirmed = await book(at(18, 10), w.patientB);
    await enqueueDueReminders(w.ctx, { windowHours: 24 * 4 });
    const reminders = await w.ctx.db.select().from(appointmentNotificationOutbox).where(eq(appointmentNotificationOutbox.eventKey, "AppointmentReminder"));
    assert.equal(reminders.length, 1, "an unconfirmed request is not reminded");
    await processNotificationBatch(deps(email));
    await processNotificationBatch(deps(email));
    const reminderMails = patientMail(email).filter((m) => /gentle reminder/.test(m.text));
    assert.equal(reminderMails.length, 1, "sent exactly once");
    assert.match(reminderMails[0].text, /17 August 2026/);
    assert.match(reminderMails[0].text, /\(IST, Indian Standard Time\)/);
    assert.doesNotMatch(reminderMails[0].text, SENSITIVE);
    assert.equal(email.sent.filter((m) => m.to === "vandana@example.test" && /gentle reminder/.test(m.text)).length, 0, "reminders go to the patient only");
    // moving the appointment gives it a reminder for the new time; the cancelled one is not reminded
    const slots = await listRescheduleSlots(w.ctx, w.psychologistPrincipal, { publicId: soon, dateLocal: "2026-08-18" });
    if (!slots.ok || !("slots" in slots)) throw new Error("slots");
    const moved = await rescheduleAppointment(w.ctx, op(soon, (await row(soon)).version, { requestedStart: slots.slots[slots.slots.length - 1].start }) as never);
    assert.equal(moved.ok, true, JSON.stringify(moved));
    const afterMove = await enqueueDueReminders(w.ctx, { windowHours: 24 * 5 });
    assert.equal(afterMove.planned, 1);
    const cancelled = await cancelAppointment(w.ctx, op(soon, (await row(soon)).version, { reasonCode: "OTHER" }) as never);
    assert.equal(cancelled.ok, true);
    await processNotificationBatch(deps(email));
    assert.equal(patientMail(email).filter((m) => /gentle reminder/.test(m.text)).length, 1, "the reminder for a cancelled appointment was skipped");
    assert.ok(unconfirmed);
    assert.equal(reminderEventId("a", new Date(0)), reminderEventId("a", new Date(0)));
    assert.notEqual(reminderEventId("a", new Date(0)), reminderEventId("a", new Date(1)));
    assert.match(reminderEventId("a", new Date(0)), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("[TC-NTF-004] missing, unverified and invalid patient emails are skipped gracefully with a recorded reason and never block other messages", async () => {
    const { w, deps, book, patientMail } = await setup();
    const email = createRecordingEmailSender();
    await book(at(17, 10));
    for (const bad of ["", "not-an-email", "a@b", "spaces in@example.test"]) {
      await w.ctx.db.update(users).set({ email: bad }).where(eq(users.id, w.patientA.userId));
      await processNotificationBatch(deps(email));
    }
    assert.equal(patientMail(email).length, 0, "nothing was sent to an unusable address");
    const patientDelivery = (await w.ctx.db.select().from(appointmentNotificationDeliveries)).find((d) => d.recipientRole === "PATIENT" && d.channel === "EMAIL");
    assert.equal(patientDelivery?.status, "SKIPPED");
    assert.equal(patientDelivery?.lastErrorCode, "EMAIL_UNVERIFIED");
    assert.ok(email.sent.some((m) => m.to === "vandana@example.test"), "the practice notification was still sent");
    const [outbox] = await w.ctx.db.select().from(appointmentNotificationOutbox);
    assert.ok(["SENT", "DEAD", "FAILED"].includes(outbox.status) || outbox.status === "SENT");
  });

  it("[TC-NTF-005] delivery status, attempts and timestamps are recorded; a transient failure is retried and then sent; the practice sees it without any personal data", async () => {
    const { w, deps, book, op } = await setup();
    await book(at(17, 10));
    const email = createScriptedEmailSender([{ ok: false, category: "TRANSIENT", code: "TIMEOUT" }]);
    await processNotificationBatch(deps(email));
    let deliveries = await w.ctx.db.select().from(appointmentNotificationDeliveries);
    assert.ok(deliveries.some((d) => d.status === "RETRY" && d.lastErrorCode === "TIMEOUT"), "the failed delivery is waiting for a retry");
    const overviewBefore = await getNotificationOverview(w.ctx, w.psychologistPrincipal);
    assert.ok(overviewBefore.ok);
    if (!overviewBefore.ok) return;
    assert.ok(overviewBefore.attention.some((r) => r.status === "RETRY" && /retried/.test(r.explanation ?? "")));
    await processNotificationBatch(deps(email));
    deliveries = await w.ctx.db.select().from(appointmentNotificationDeliveries);
    assert.ok(deliveries.every((d) => d.status === "SENT"), "retried and delivered");
    const patient = deliveries.find((d) => d.recipientRole === "PATIENT");
    assert.ok(patient?.sentAt instanceof Date && patient.attemptCount === 2);
    const attempts = await w.ctx.db.select().from(appointmentNotificationAttempts).where(eq(appointmentNotificationAttempts.deliveryId, patient!.id));
    assert.deepEqual(attempts.map((a) => a.result).sort(), ["RETRY", "SENT"]);
    assert.ok(attempts.every((a) => a.attemptedAt instanceof Date));
    const overview = await getNotificationOverview(w.ctx, w.psychologistPrincipal);
    assert.ok(overview.ok);
    if (!overview.ok) return;
    assert.equal(overview.counts.SENT, 2);
    assert.equal(overview.queued, 0);
    assert.equal(overview.attention.length, 0);
    assert.ok(overview.recentSent.length > 0);
    const text = JSON.stringify(overview);
    assert.doesNotMatch(text, /@example\.test|patient-a|Dear |\+91/, "no email address, name or message text in the overview");
    // access: another psychologist sees nothing; patients and anonymous are refused
    const other = await createPsychologistPersona(w);
    const mine = await getNotificationOverview(w.ctx, other.principal);
    assert.ok(mine.ok && Object.keys(mine.counts).length === 0 && mine.recentSent.length === 0);
    assert.equal((await getNotificationOverview(w.ctx, w.patientA.principal)).ok, false);
    assert.equal((await getNotificationOverview(w.ctx, null)).ok, false);
    assert.ok(op);
  });

  it("[TC-NTF-006] messages are written only by the committed transaction: a failure after the outbox insert rolls back the change and leaves nothing to send", async () => {
    const { w, deps, book, row, op } = await setup();
    const a = await book(at(17, 10));
    const before = (await w.ctx.db.select().from(appointmentNotificationOutbox)).length;
    const version = (await row(a)).version;
    const failed = await confirmAppointment(w.ctx, { ...op(a, version), hooks: { afterOutboxInsert: async () => { throw new Error("simulated failure"); } } } as never).catch(() => ({ ok: false }));
    assert.equal(failed.ok, false);
    assert.equal((await row(a)).status, "PENDING", "the appointment did not change");
    assert.equal((await w.ctx.db.select().from(appointmentNotificationOutbox)).length, before, "no outbox row was left behind");
    const email = createRecordingEmailSender();
    await processNotificationBatch(deps(email));
    assert.equal(email.sent.filter((m) => /has been confirmed/.test(m.text)).length, 0, "no confirmation email exists for the failed confirmation");
  });

  it("[TC-NTF-007] duplicate prevention: repeated and concurrent batches send each message once", async () => {
    const { w, deps, book, confirm, patientMail } = await setup();
    const email = createRecordingEmailSender();
    const a = await book(at(17, 10));
    await confirm(a);
    await Promise.all([processNotificationBatch(deps(email)), processNotificationBatch(deps(email)), processNotificationBatch(deps(email))]);
    await processNotificationBatch(deps(email));
    const mails = patientMail(email);
    assert.equal(mails.filter((m) => /has been recorded/.test(m.text)).length, 1);
    assert.equal(mails.filter((m) => /has been confirmed/.test(m.text)).length, 1);
    const deliveries = await w.ctx.db.select().from(appointmentNotificationDeliveries);
    assert.equal(new Set(deliveries.map((d) => `${d.outboxId}:${d.channel}:${d.recipientRole}`)).size, deliveries.length, "one delivery per message and recipient");
  });
});
