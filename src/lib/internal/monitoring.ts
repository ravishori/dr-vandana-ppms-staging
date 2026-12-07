import { and, count, desc, eq, gte, inArray, sql } from "drizzle-orm";

import {
  appointments,
  appointmentNotificationDeliveries,
  appointmentNotificationOutbox,
  appointmentTypes,
} from "@/lib/appointments/schema";
import { appendAuditLog } from "@/lib/identity/audit";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { InternalRole, PermissionName } from "@/lib/identity/constants";
import type { IdentityContext } from "@/lib/identity/context";
import {
  auditLogs,
  patientProfiles,
  roles,
  securityEvents,
  sessions,
  userRoles,
  users,
} from "@/lib/identity/schema";
import {
  getErrorEvent,
  queryErrorEvents,
  resolveErrorEvent,
  type ErrorListFilters,
  type ErrorRow,
} from "@/lib/observability/error-store";
import { errorEvents } from "@/lib/observability/error-schema";

/**
 * Permission-gated read models for the Super Admin and Admin portals (and the front-desk list for STAFF).
 * Every function re-checks the principal on the server: an internal role, completed MFA, and the named permission.
 * Nothing here returns a password hash, token, session identifier, patient contact detail or clinical content.
 */
export type Denied = { ok: false; message: string };
const DENIED: Denied = {
  ok: false,
  message: "You do not have access to that.",
};
const INTERNAL: readonly InternalRole[] = ["SUPER_ADMIN", "ADMIN", "STAFF"];

export function allowed(
  principal: AuthorizationPrincipal | null,
  permission: PermissionName,
): principal is AuthorizationPrincipal {
  return Boolean(
    principal &&
    principal.mfaCompleted &&
    principal.roles.some((role) =>
      (INTERNAL as readonly string[]).includes(role),
    ) &&
    principal.permissions.includes(permission),
  );
}

const PAGE_SIZE = 25;
const clampPage = (page: number | undefined) =>
  Number.isInteger(page) && (page as number) > 0
    ? Math.min(page as number, 1000)
    : 1;

/* ---------------------------------------------------------------- errors */

export type RestrictedErrorRow = Omit<
  ErrorRow,
  "sanitizedStackTrace" | "sanitizedMetadata" | "exceptionType"
> & {
  sanitizedStackTrace: null;
  sanitizedMetadata: null;
  exceptionType: null;
};

/** Without VIEW_ERROR_TECHNICAL_DETAILS the stack, raw metadata and exception type are removed before leaving this module. */
export function restrictErrorRow(
  row: ErrorRow,
  principal: AuthorizationPrincipal,
): ErrorRow | RestrictedErrorRow {
  if (principal.permissions.includes("VIEW_ERROR_TECHNICAL_DETAILS"))
    return row;
  return {
    ...row,
    sanitizedStackTrace: null,
    sanitizedMetadata: null,
    exceptionType: null,
  };
}

export async function listErrorsFor(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  filters: ErrorListFilters,
) {
  if (!allowed(principal, "VIEW_ERRORS")) return DENIED;
  const result = await queryErrorEvents(ctx.db, filters);
  return {
    ok: true as const,
    ...result,
    rows: result.rows.map((row) => restrictErrorRow(row, principal)),
  };
}

export async function getErrorFor(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  id: string,
) {
  if (!allowed(principal, "VIEW_ERRORS")) return DENIED;
  const row = await getErrorEvent(ctx.db, id);
  return row
    ? { ok: true as const, row: restrictErrorRow(row, principal) }
    : { ok: false as const, message: "That error was not found." };
}

export async function resolveErrorFor(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: { id: string; status: string; note?: string },
): Promise<{ ok: boolean; message: string }> {
  const actor = principal;
  if (!allowed(principal, "RESOLVE_ERRORS")) {
    if (actor)
      await appendAuditLog(ctx, {
        actorUserId: actor.userId,
        action: "ERROR_EVENT_UPDATED",
        targetType: "error_event",
        result: "DENIED",
      });
    return DENIED;
  }
  const existing = await getErrorEvent(ctx.db, input.id);
  if (!existing) return { ok: false, message: "That error was not found." };
  const result = await resolveErrorEvent(ctx.db, {
    id: input.id,
    status: input.status,
    note: input.note,
    userId: principal.userId,
    now: ctx.now(),
  });
  if (!result.ok)
    return { ok: false, message: "Please choose a valid status." };
  await appendAuditLog(ctx, {
    actorUserId: principal.userId,
    action: "ERROR_EVENT_UPDATED",
    targetType: "error_event",
    targetId: existing.errorUuid,
    result: "SUCCESS",
    metadata: { status: input.status, severity: existing.severity },
  });
  return { ok: true, message: "Saved." };
}

/* ------------------------------------------------------------- dashboard */

export async function getSystemDashboard(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
) {
  if (!allowed(principal, "VIEW_SYSTEM_HEALTH")) return DENIED;
  const now = ctx.now();
  const day = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const accounts = await ctx.db
    .select({ role: roles.name, status: users.status, value: count() })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(
      inArray(roles.name, ["SUPER_ADMIN", "ADMIN", "STAFF", "PSYCHOLOGIST"]),
    )
    .groupBy(roles.name, users.status);
  const openErrors = await ctx.db
    .select({ severity: errorEvents.severity, value: count() })
    .from(errorEvents)
    .where(inArray(errorEvents.resolutionStatus, ["OPEN", "ACKNOWLEDGED"]))
    .groupBy(errorEvents.severity);
  const [recentErrors] = await ctx.db
    .select({ value: count() })
    .from(errorEvents)
    .where(gte(errorEvents.lastSeenAt, day));
  const queued = await ctx.db
    .select({
      status: appointmentNotificationDeliveries.status,
      value: count(),
    })
    .from(appointmentNotificationDeliveries)
    .groupBy(appointmentNotificationDeliveries.status);
  const [activeSessions] = await ctx.db
    .select({ value: count() })
    .from(sessions)
    .where(
      and(sql`${sessions.revokedAt} is null`, gte(sessions.expiresAt, now)),
    );
  return {
    ok: true as const,
    accounts: accounts.map((row) => ({
      role: row.role,
      status: row.status,
      count: Number(row.value),
    })),
    openErrors: Object.fromEntries(
      openErrors.map((row) => [row.severity, Number(row.value)]),
    ) as Record<string, number>,
    errorsLast24h: Number(recentErrors?.value ?? 0),
    deliveries: Object.fromEntries(
      queued.map((row) => [row.status, Number(row.value)]),
    ) as Record<string, number>,
    activeSessions: Number(activeSessions?.value ?? 0),
  };
}

export async function getSystemHealth(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  environment: string,
) {
  if (!allowed(principal, "VIEW_SYSTEM_HEALTH")) return DENIED;
  const started = Date.now();
  let database: "ok" | "unreachable" = "ok";
  try {
    await ctx.db.execute(sql`select 1`);
  } catch {
    database = "unreachable";
  }
  const latencyMs = Date.now() - started;
  const hour = new Date(ctx.now().getTime() - 60 * 60 * 1000);
  const [lastHour] = await ctx.db
    .select({ value: count() })
    .from(errorEvents)
    .where(gte(errorEvents.lastSeenAt, hour));
  const [critical] = await ctx.db
    .select({ value: count() })
    .from(errorEvents)
    .where(
      and(
        eq(errorEvents.severity, "CRITICAL"),
        inArray(errorEvents.resolutionStatus, ["OPEN", "ACKNOWLEDGED"]),
      ),
    );
  const [stuck] = await ctx.db
    .select({ value: count() })
    .from(appointmentNotificationDeliveries)
    .where(
      inArray(appointmentNotificationDeliveries.status, ["FAILED", "DEAD"]),
    );
  return {
    ok: true as const,
    environment,
    database,
    latencyMs,
    errorsLastHour: Number(lastHour?.value ?? 0),
    openCritical: Number(critical?.value ?? 0),
    failedDeliveries: Number(stuck?.value ?? 0),
    checkedAt: ctx.now(),
  };
}

/* ----------------------------------------------------- logs and activity */

export async function getSecurityLog(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: { page?: number; kind?: "audit" | "security" },
) {
  if (!allowed(principal, "VIEW_SECURITY_LOGS")) return DENIED;
  const page = clampPage(input.page);
  const offset = (page - 1) * PAGE_SIZE;
  if (input.kind === "security") {
    const rows = await ctx.db
      .select({
        id: securityEvents.id,
        eventType: securityEvents.eventType,
        at: securityEvents.createdAt,
        actor: users.publicId,
      })
      .from(securityEvents)
      .leftJoin(users, eq(users.id, securityEvents.userId))
      .orderBy(desc(securityEvents.createdAt))
      .limit(PAGE_SIZE + 1)
      .offset(offset);
    return {
      ok: true as const,
      page,
      hasNext: rows.length > PAGE_SIZE,
      rows: rows
        .slice(0, PAGE_SIZE)
        .map((r) => ({
          id: r.id,
          what: r.eventType,
          result: null as string | null,
          target: null as string | null,
          at: r.at,
          actor: r.actor,
        })),
    };
  }
  const rows = await ctx.db
    .select({
      id: auditLogs.id,
      action: auditLogs.action,
      result: auditLogs.result,
      targetType: auditLogs.targetType,
      at: auditLogs.createdAt,
      actor: users.publicId,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .orderBy(desc(auditLogs.createdAt))
    .limit(PAGE_SIZE + 1)
    .offset(offset);
  return {
    ok: true as const,
    page,
    hasNext: rows.length > PAGE_SIZE,
    rows: rows
      .slice(0, PAGE_SIZE)
      .map((r) => ({
        id: r.id,
        what: r.action,
        result: r.result as string | null,
        target: r.targetType,
        at: r.at,
        actor: r.actor,
      })),
  };
}

/** Audit rows written by internal accounts (SUPER_ADMIN, ADMIN, STAFF), newest first. */
export async function getAdminActivity(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: { page?: number },
) {
  if (!allowed(principal, "VIEW_ADMIN_ACTIVITY")) return DENIED;
  const page = clampPage(input.page);
  const rows = await ctx.db
    .select({
      id: auditLogs.id,
      action: auditLogs.action,
      result: auditLogs.result,
      targetType: auditLogs.targetType,
      at: auditLogs.createdAt,
      actor: users.publicId,
      role: roles.name,
    })
    .from(auditLogs)
    .innerJoin(users, eq(users.id, auditLogs.actorUserId))
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(inArray(roles.name, ["SUPER_ADMIN", "ADMIN", "STAFF"]))
    .orderBy(desc(auditLogs.createdAt))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return {
    ok: true as const,
    page,
    hasNext: rows.length > PAGE_SIZE,
    rows: rows.slice(0, PAGE_SIZE),
  };
}

/* ---------------------------------------------- appointments and reports */

export type AdminAppointmentRow = {
  publicId: string;
  status: string;
  startsAt: Date;
  type: string;
  patientPublicId: string;
};

/** Operational overview for ADMIN: identifiers, time and status only. No patient name, contact or reason text. */
export async function listAppointmentsForAdmin(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: { status?: string; page?: number },
) {
  if (!allowed(principal, "VIEW_ALL_APPOINTMENTS")) return DENIED;
  const page = clampPage(input.page);
  const filter =
    input.status && /^[A-Z_]{3,30}$/.test(input.status)
      ? eq(appointments.status, input.status)
      : undefined;
  const rows = await ctx.db
    .select({
      publicId: appointments.publicId,
      status: appointments.status,
      startsAt: appointments.startsAt,
      type: appointmentTypes.name,
      patientPublicId: users.publicId,
    })
    .from(appointments)
    .innerJoin(
      appointmentTypes,
      eq(appointmentTypes.id, appointments.appointmentTypeId),
    )
    .innerJoin(users, eq(users.id, appointments.patientUserId))
    .where(filter)
    .orderBy(desc(appointments.startsAt))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return {
    ok: true as const,
    page,
    hasNext: rows.length > PAGE_SIZE,
    rows: rows.slice(0, PAGE_SIZE) as AdminAppointmentRow[],
  };
}

export type FrontDeskRow = {
  publicId: string;
  status: string;
  startsAt: Date;
  type: string;
  patientName: string;
};

/**
 * Front desk list for STAFF: today and the next seven days, active statuses only. Shows the patient's display name so the
 * desk can greet them; no contact details, notes, reasons or history.
 */
export async function listFrontDeskAppointments(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  window?: { from: Date; to: Date },
) {
  if (!allowed(principal, "VIEW_FRONTDESK_APPOINTMENTS")) return DENIED;
  const from =
    window?.from ?? new Date(ctx.now().getTime() - 12 * 60 * 60 * 1000);
  const to =
    window?.to ?? new Date(ctx.now().getTime() + 7 * 24 * 60 * 60 * 1000);
  const rows = await ctx.db
    .select({
      publicId: appointments.publicId,
      status: appointments.status,
      startsAt: appointments.startsAt,
      type: appointmentTypes.name,
      patientName: patientProfiles.displayName,
    })
    .from(appointments)
    .innerJoin(
      appointmentTypes,
      eq(appointmentTypes.id, appointments.appointmentTypeId),
    )
    .innerJoin(
      patientProfiles,
      eq(patientProfiles.userId, appointments.patientUserId),
    )
    .where(
      and(
        gte(appointments.startsAt, from),
        sql`${appointments.startsAt} <= ${to.toISOString()}::timestamptz`,
        inArray(appointments.status, [
          "PENDING",
          "CONFIRMED",
          "RESCHEDULE_REQUESTED",
        ]),
      ),
    )
    .orderBy(appointments.startsAt)
    .limit(100);
  return { ok: true as const, rows: rows as FrontDeskRow[] };
}

export async function getOperationalReport(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  days = 30,
) {
  if (!allowed(principal, "VIEW_REPORTS")) return DENIED;
  const since = new Date(
    ctx.now().getTime() -
      Math.min(Math.max(days, 1), 365) * 24 * 60 * 60 * 1000,
  );
  const byStatus = await ctx.db
    .select({ status: appointments.status, value: count() })
    .from(appointments)
    .where(gte(appointments.createdAt, since))
    .groupBy(appointments.status);
  const deliveries = await ctx.db
    .select({
      status: appointmentNotificationDeliveries.status,
      value: count(),
    })
    .from(appointmentNotificationDeliveries)
    .where(gte(appointmentNotificationDeliveries.createdAt, since))
    .groupBy(appointmentNotificationDeliveries.status);
  const errors = await ctx.db
    .select({ severity: errorEvents.severity, value: count() })
    .from(errorEvents)
    .where(gte(errorEvents.lastSeenAt, since))
    .groupBy(errorEvents.severity);
  const to = (rows: { value: unknown }[], key: string) =>
    Object.fromEntries(
      rows.map((row) => [
        (row as Record<string, string>)[key],
        Number(row.value),
      ]),
    ) as Record<string, number>;
  return {
    ok: true as const,
    days,
    appointmentsByStatus: to(byStatus, "status"),
    deliveriesByStatus: to(deliveries, "status"),
    errorsBySeverity: to(errors, "severity"),
  };
}

export async function getMessageStatus(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
) {
  if (!allowed(principal, "VIEW_MESSAGE_STATUS")) return DENIED;
  const since = new Date(ctx.now().getTime() - 7 * 24 * 60 * 60 * 1000);
  const rows = await ctx.db
    .select({
      event: appointmentNotificationOutbox.eventKey,
      status: appointmentNotificationDeliveries.status,
      errorCode: appointmentNotificationDeliveries.lastErrorCode,
      value: count(),
    })
    .from(appointmentNotificationDeliveries)
    .innerJoin(
      appointmentNotificationOutbox,
      eq(
        appointmentNotificationOutbox.id,
        appointmentNotificationDeliveries.outboxId,
      ),
    )
    .where(gte(appointmentNotificationDeliveries.createdAt, since))
    .groupBy(
      appointmentNotificationOutbox.eventKey,
      appointmentNotificationDeliveries.status,
      appointmentNotificationDeliveries.lastErrorCode,
    );
  return {
    ok: true as const,
    days: 7,
    rows: rows.map((row) => ({
      event: row.event,
      status: row.status,
      errorCode: row.errorCode,
      count: Number(row.value),
    })),
  };
}
