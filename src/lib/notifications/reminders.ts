import { createHash } from "node:crypto";

import { and, asc, eq, gt, lte } from "drizzle-orm";

import { PRACTICE_TIMEZONE } from "@/lib/appointments/constants";
import { appointmentNotificationOutbox, appointments } from "@/lib/appointments/schema";
import type { IdentityContext } from "@/lib/identity/context";
import { generateUuid } from "@/lib/identity/crypto";
import { logStructured } from "@/lib/observability/logger";

/**
 * Appointment reminders. A reminder is planned for a CONFIRMED appointment that starts within the reminder window. It is an
 * ordinary outbox event (event key AppointmentReminder), so it is expanded, retried, recorded and skipped by the same
 * dispatcher as every other message.
 *
 * Duplicate protection: the outbox event id is derived from the appointment and its start time, and event ids are unique in
 * the database. Planning twice (or from two processes at once) creates one reminder; a rescheduled appointment has a new start
 * time and therefore gets its own reminder. A reminder is also re-checked when it is sent (the appointment must still be
 * confirmed and still start at the planned time), so a cancelled or moved appointment is never reminded.
 */
export const DEFAULT_REMINDER_WINDOW_HOURS = 24;
const MAX_PLANNED_PER_RUN = 200;

export function reminderEventId(appointmentId: string, startsAt: Date): string {
  const hex = createHash("sha256").update(`reminder:${appointmentId}:${startsAt.toISOString()}`).digest("hex");
  // shape the first 128 bits as a version 4 style UUID so it fits the uuid column
  const bytes = hex.slice(0, 32).split("");
  bytes[12] = "4";
  bytes[16] = "89ab"[Number.parseInt(bytes[16], 16) % 4];
  const joined = bytes.join("");
  return `${joined.slice(0, 8)}-${joined.slice(8, 12)}-${joined.slice(12, 16)}-${joined.slice(16, 20)}-${joined.slice(20, 32)}`;
}

export async function enqueueDueReminders(
  ctx: IdentityContext,
  options: { windowHours?: number } = {},
): Promise<{ considered: number; planned: number }> {
  const now = ctx.now();
  const hours = Number.isFinite(options.windowHours) && (options.windowHours as number) > 0 ? (options.windowHours as number) : DEFAULT_REMINDER_WINDOW_HOURS;
  const horizon = new Date(now.getTime() + hours * 60 * 60 * 1000);
  const due = await ctx.db
    .select({ id: appointments.id, publicId: appointments.publicId, startsAt: appointments.startsAt, endsAt: appointments.endsAt })
    .from(appointments)
    .where(and(eq(appointments.status, "CONFIRMED"), gt(appointments.startsAt, now), lte(appointments.startsAt, horizon)))
    .orderBy(asc(appointments.startsAt))
    .limit(MAX_PLANNED_PER_RUN);
  let planned = 0;
  for (const appointment of due) {
    const inserted = await ctx.db
      .insert(appointmentNotificationOutbox)
      .values({
        id: generateUuid(),
        eventId: reminderEventId(appointment.id, appointment.startsAt),
        eventKey: "AppointmentReminder",
        appointmentId: appointment.id,
        payloadNonSensitive: {
          appointmentPublicId: appointment.publicId,
          status: "CONFIRMED",
          startsAt: appointment.startsAt.toISOString(),
          endsAt: appointment.endsAt.toISOString(),
          timezone: PRACTICE_TIMEZONE,
        },
        status: "PENDING",
        attemptCount: 0,
        nextAttemptAt: null,
        createdAt: now,
      })
      .onConflictDoNothing({ target: appointmentNotificationOutbox.eventId })
      .returning({ id: appointmentNotificationOutbox.id });
    planned += inserted.length;
  }
  logStructured("INFO", { operation: "notificationReminders", considered: due.length, planned });
  return { considered: due.length, planned };
}
