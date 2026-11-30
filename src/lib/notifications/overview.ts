import { and, count, desc, eq, gte, inArray, sql } from "drizzle-orm";

import type { LifecycleFailure } from "@/lib/appointments/lifecycle";
import { authorizePracticePsychologist } from "@/lib/appointments/lifecycle";
import {
  appointmentNotificationDeliveries,
  appointmentNotificationOutbox,
  appointments,
} from "@/lib/appointments/schema";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";

/**
 * Operational view of message delivery for the signed-in psychologist's own appointments. It shows WHAT happened to each
 * message (event, recipient role, status, attempts, error category, times) and the appointment reference, never an email
 * address, a patient name or any message content.
 */
export const OVERVIEW_DAYS = 7;
export const OVERVIEW_ATTENTION_LIMIT = 50;

export const EVENT_LABELS: Record<string, string> = {
  AppointmentRequested: "Request received",
  AppointmentConfirmed: "Confirmed",
  AppointmentRejected: "Declined",
  AppointmentCancelled: "Cancelled",
  AppointmentRescheduleRequested: "Reschedule requested",
  AppointmentRescheduled: "Rescheduled",
  AppointmentCompleted: "Completed",
  AppointmentNoShow: "No-show",
  AppointmentReminder: "Reminder",
};

/** What each recorded outcome means for the practice, in plain words. */
export const ERROR_EXPLANATIONS: Record<string, string> = {
  EMAIL_UNVERIFIED: "The patient has no verified, valid email address, so nothing was sent.",
  POLICY_SKIPPED: "Not sent because the appointment changed after this message was planned.",
  EMAIL_NOT_CONFIGURED: "Email sending is not configured on the server.",
  AUTHENTICATION_ERROR: "The email provider rejected the sign-in details. Check the email settings.",
  INVALID_CREDENTIALS: "The email provider rejected the sign-in details. Check the email settings.",
  TIMEOUT: "The email provider did not answer in time. It will be retried.",
  CONNECTION_FAILURE: "The email provider could not be reached. It will be retried.",
  PROVIDER_UNAVAILABLE: "The email provider is temporarily unavailable. It will be retried.",
  RATE_LIMITED: "The email provider asked us to slow down. It will be retried.",
  PROVIDER_5XX: "The email provider had a temporary problem. It will be retried.",
  INVALID_RECIPIENT: "The email address was refused as invalid.",
  PERMANENT_PROVIDER_ERROR: "The email provider refused the message permanently.",
  MISSING_VARIABLE: "The message could not be built because appointment details were missing.",
  MISSING_TEMPLATE: "The message template is missing.",
  INVALID_REQUEST: "The appointment for this message no longer exists.",
};

export type DeliveryRow = {
  appointmentPublicId: string;
  event: string;
  recipientRole: string;
  status: string;
  attempts: number;
  errorCode: string | null;
  explanation: string | null;
  nextAttemptAt: string | null;
  updatedAt: string;
  sentAt: string | null;
};

export type NotificationOverview = {
  ok: true;
  days: number;
  counts: Record<string, number>;
  queued: number;
  attention: DeliveryRow[];
  recentSent: DeliveryRow[];
};

function toRow(row: {
  publicId: string;
  eventKey: string;
  recipientRole: string;
  status: string;
  attemptCount: number;
  lastErrorCode: string | null;
  nextAttemptAt: Date | null;
  updatedAt: Date;
  sentAt: Date | null;
}): DeliveryRow {
  return {
    appointmentPublicId: row.publicId,
    event: EVENT_LABELS[row.eventKey] ?? row.eventKey,
    recipientRole: row.recipientRole === "PATIENT" ? "Patient" : "Practice",
    status: row.status,
    attempts: row.attemptCount,
    errorCode: row.lastErrorCode,
    explanation: row.lastErrorCode ? (ERROR_EXPLANATIONS[row.lastErrorCode] ?? "The message could not be delivered.") : null,
    nextAttemptAt: row.nextAttemptAt ? row.nextAttemptAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
  };
}

export async function getNotificationOverview(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
): Promise<NotificationOverview | LifecycleFailure> {
  const authorized = await authorizePracticePsychologist(ctx, principal);
  if (!authorized.ok) return authorized;
  const since = new Date(ctx.now().getTime() - OVERVIEW_DAYS * 24 * 60 * 60 * 1000);
  const mine = and(eq(appointments.psychologistUserId, authorized.principal.userId), gte(appointmentNotificationDeliveries.createdAt, since));

  const grouped = await ctx.db
    .select({ status: appointmentNotificationDeliveries.status, value: count() })
    .from(appointmentNotificationDeliveries)
    .innerJoin(appointmentNotificationOutbox, eq(appointmentNotificationOutbox.id, appointmentNotificationDeliveries.outboxId))
    .innerJoin(appointments, eq(appointments.id, appointmentNotificationOutbox.appointmentId))
    .where(and(mine, sql`${appointmentNotificationDeliveries.channel} = 'EMAIL'`))
    .groupBy(appointmentNotificationDeliveries.status);
  const counts: Record<string, number> = {};
  for (const row of grouped) counts[row.status] = Number(row.value);

  const select = {
    publicId: appointments.publicId,
    eventKey: appointmentNotificationOutbox.eventKey,
    recipientRole: appointmentNotificationDeliveries.recipientRole,
    status: appointmentNotificationDeliveries.status,
    attemptCount: appointmentNotificationDeliveries.attemptCount,
    lastErrorCode: appointmentNotificationDeliveries.lastErrorCode,
    nextAttemptAt: appointmentNotificationDeliveries.nextAttemptAt,
    updatedAt: appointmentNotificationDeliveries.updatedAt,
    sentAt: appointmentNotificationDeliveries.sentAt,
  };
  const base = () =>
    ctx.db
      .select(select)
      .from(appointmentNotificationDeliveries)
      .innerJoin(appointmentNotificationOutbox, eq(appointmentNotificationOutbox.id, appointmentNotificationDeliveries.outboxId))
      .innerJoin(appointments, eq(appointments.id, appointmentNotificationOutbox.appointmentId));
  const attention = await base()
    .where(and(mine, sql`${appointmentNotificationDeliveries.channel} = 'EMAIL'`, inArray(appointmentNotificationDeliveries.status, ["RETRY", "DEAD", "FAILED", "SKIPPED"])))
    .orderBy(desc(appointmentNotificationDeliveries.updatedAt))
    .limit(OVERVIEW_ATTENTION_LIMIT);
  const recentSent = await base()
    .where(and(mine, sql`${appointmentNotificationDeliveries.channel} = 'EMAIL'`, eq(appointmentNotificationDeliveries.status, "SENT")))
    .orderBy(desc(appointmentNotificationDeliveries.sentAt))
    .limit(10);

  return {
    ok: true,
    days: OVERVIEW_DAYS,
    counts,
    queued: (counts.PENDING ?? 0) + (counts.PROCESSING ?? 0) + (counts.RETRY ?? 0),
    attention: attention.map(toRow),
    recentSent: recentSent.map(toRow),
  };
}
