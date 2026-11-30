import { and, asc, count, desc, eq, gte, inArray, max, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import { APPOINTMENT_STATUS_LABELS } from "@/lib/appointments/constants";
import { authorizePracticePsychologist } from "@/lib/appointments/lifecycle";
import { appointmentTypes, appointments } from "@/lib/appointments/schema";
import { appendAuditLog } from "@/lib/identity/audit";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";
import type { IdentityDb } from "@/lib/identity/db";
import { patientProfiles, users } from "@/lib/identity/schema";
import { revokeAllUserSessions } from "@/lib/identity/sessions";
import {
  ALLOWED_STATUS_MOVES,
  GENDER_OPTIONS,
  PATIENT_STATUS_LABELS,
  STATUS_REASONS,
} from "@/lib/practice/patient-constants";

export * from "@/lib/practice/patient-constants";

/**
 * Patient management for the signed-in psychologist (no clinical data, no confidential intake).
 *
 *  - Scope: a psychologist sees and changes only patients who have (or had) at least one appointment with THEM. Anything
 *    else is reported as NOT_FOUND, never as FORBIDDEN, so existence is not revealed.
 *  - The acting psychologist is always the authenticated principal; nothing from a form names the actor.
 *  - Writes are optimistic: the caller sends the `updatedAt` it read; a stale value is refused (STALE) instead of overwriting.
 *  - Audit rows carry public ids, field NAMES and enumerated codes only: never names, contact details or free text.
 *  - Email and mobile are login and verification identities and are shown but not edited here (they need a re-verification
 *    flow that does not exist yet).
 */

export const PATIENT_PAGE_SIZE = 20;
export const PATIENT_HISTORY_LIMIT = 100;
export const PATIENT_MESSAGES = {
  unauthenticated: "Please sign in to continue.",
  forbidden: "You do not have access to that.",
  notFound: "That patient was not found.",
  invalid: "Please check the highlighted fields and try again.",
  stale: "This record was changed by someone else. Reload it and try again.",
  rateLimited: "Too many changes in a short time. Please wait a moment and try again.",
  duplicate: "Another patient of yours has the same name and date of birth. Confirm to save anyway.",
  upcoming: "This patient has upcoming appointments. Confirm to continue; the appointments are not cancelled.",
  notAllowed: "That status change is not allowed.",
  noChange: "Nothing was changed.",
  saved: "Patient details saved.",
  statusChanged: "Patient status updated.",
  failed: "Something went wrong. Nothing was saved. Please try again.",
} as const;

export type PatientFailure = {
  ok: false;
  code:
    | "UNAUTHENTICATED"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "VALIDATION"
    | "STALE"
    | "RATE_LIMITED"
    | "DUPLICATE"
    | "UPCOMING_APPOINTMENTS"
    | "NOT_ALLOWED"
    | "FAILED";
  message: string;
  fields?: string[];
  /** Duplicate candidates (public ids only) or the number of upcoming appointments. */
  detail?: { duplicates?: string[]; upcoming?: number };
};

/** A timestamp parameter for raw SQL fragments (the driver cannot bind a Date there; column comparisons are unaffected). */
const ts = (value: Date) => sql`${value.toISOString()}::timestamptz`;

const OPEN_STATUSES = ["REQUESTED", "PENDING", "CONFIRMED", "RESCHEDULE_REQUESTED"] as const;

// ---------------------------------------------------------------------------------------------------------------------
// Directory
// ---------------------------------------------------------------------------------------------------------------------

export type PatientDirectoryQuery = {
  q?: string;
  status?: string;
  upcoming?: boolean;
  page?: number;
};

export type PatientDirectoryRow = {
  publicId: string;
  displayName: string;
  status: string;
  appointmentCount: number;
  lastAppointmentAt: string | null;
  nextAppointmentAt: string | null;
};

export type PatientDirectory = {
  ok: true;
  items: PatientDirectoryRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  query: { q: string; status: string; upcoming: boolean };
};

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function normaliseDirectoryQuery(input: PatientDirectoryQuery): { q: string; status: string; upcoming: boolean; page: number } {
  const q = (input.q ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const status = input.status && input.status in PATIENT_STATUS_LABELS ? input.status : "";
  const page = Number.isInteger(input.page) && (input.page as number) >= 1 ? Math.min(input.page as number, 10_000) : 1;
  return { q, status, upcoming: input.upcoming === true, page };
}

async function authorize(ctx: IdentityContext, principal: AuthorizationPrincipal | null) {
  const authorized = await authorizePracticePsychologist(ctx, principal);
  if (!authorized.ok) {
    return {
      ok: false as const,
      failure: { ok: false, code: authorized.code === "UNAUTHENTICATED" ? "UNAUTHENTICATED" : "FORBIDDEN", message: authorized.message } satisfies PatientFailure,
    };
  }
  return { ok: true as const, userId: authorized.principal.userId };
}

export async function listPatientDirectory(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: PatientDirectoryQuery,
): Promise<PatientDirectory | PatientFailure> {
  const auth = await authorize(ctx, principal);
  if (!auth.ok) return auth.failure;
  const query = normaliseDirectoryQuery(input);
  const now = ctx.now();
  const conditions: SQL[] = [eq(appointments.psychologistUserId, auth.userId)];
  if (query.status) conditions.push(eq(users.status, query.status));
  if (query.q) {
    const pattern = `%${escapeLike(query.q.toLowerCase())}%`;
    conditions.push(
      or(
        sql`lower(${patientProfiles.displayName}) like ${pattern} escape '\\'`,
        sql`lower(${users.publicId}) like ${pattern} escape '\\'`,
        sql`${users.emailNormalized} like ${pattern} escape '\\'`,
      ) as SQL,
    );
  }
  const where = and(...conditions);
  const upcomingOnly = query.upcoming
    ? sql`count(*) filter (where ${appointments.startsAt} >= ${ts(now)} and ${appointments.status} in (${sql.join(OPEN_STATUSES.map((s) => sql`${s}`), sql`, `)})) > 0`
    : undefined;

  const grouped = ctx.db
    .select({ patientUserId: appointments.patientUserId })
    .from(appointments)
    .innerJoin(users, eq(appointments.patientUserId, users.id))
    .innerJoin(patientProfiles, eq(patientProfiles.userId, users.id))
    .where(where)
    .groupBy(appointments.patientUserId)
    .having(upcomingOnly)
    .as("g");
  const [totalRow] = await ctx.db.select({ value: count() }).from(grouped);
  const total = Number(totalRow?.value ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / PATIENT_PAGE_SIZE));
  const page = Math.min(query.page, pageCount);

  const rows = await ctx.db
    .select({
      publicId: users.publicId,
      displayName: patientProfiles.displayName,
      status: users.status,
      appointmentCount: count(),
      lastAppointmentAt: max(appointments.startsAt),
      nextAppointmentAt: sql<Date | null>`min(${appointments.startsAt}) filter (where ${appointments.startsAt} >= ${ts(now)} and ${appointments.status} in (${sql.join(OPEN_STATUSES.map((s) => sql`${s}`), sql`, `)}))`,
    })
    .from(appointments)
    .innerJoin(users, eq(appointments.patientUserId, users.id))
    .innerJoin(patientProfiles, eq(patientProfiles.userId, users.id))
    .where(where)
    .groupBy(users.id, users.publicId, users.status, patientProfiles.displayName)
    .having(upcomingOnly)
    .orderBy(desc(max(appointments.startsAt)), asc(users.publicId))
    .limit(PATIENT_PAGE_SIZE)
    .offset((page - 1) * PATIENT_PAGE_SIZE);

  return {
    ok: true,
    items: rows.map((row) => ({
      publicId: row.publicId,
      displayName: row.displayName,
      status: row.status,
      appointmentCount: Number(row.appointmentCount),
      lastAppointmentAt: row.lastAppointmentAt ? row.lastAppointmentAt.toISOString() : null,
      nextAppointmentAt: row.nextAppointmentAt ? new Date(row.nextAppointmentAt as unknown as string | Date).toISOString() : null,
    })),
    total,
    page,
    pageCount,
    pageSize: PATIENT_PAGE_SIZE,
    query: { q: query.q, status: query.status, upcoming: query.upcoming },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------------------------------------------------

export type PatientAppointmentRow = {
  publicId: string;
  typeName: string;
  status: string;
  statusLabel: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
};

export type PatientProfileView = {
  ok: true;
  publicId: string;
  displayName: string;
  email: string;
  emailVerified: boolean;
  mobile: string | null;
  mobileVerified: boolean;
  dateOfBirth: string | null;
  gender: string | null;
  emergencyContact: string | null;
  status: string;
  registeredAt: string;
  lastLoginAt: string | null;
  /** Concurrency tokens for the two forms. */
  profileUpdatedAt: string;
  statusUpdatedAt: string;
  appointmentCount: number;
  upcomingOpenCount: number;
  history: PatientAppointmentRow[];
  historyTruncated: boolean;
  allowedStatusMoves: string[];
};

async function findOwnPatient(db: IdentityDb | IdentityContext["db"], psychologistUserId: string, publicId: string) {
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(publicId)) return null;
  const [row] = await db
    .select({
      userId: users.id,
      publicId: users.publicId,
      email: users.email,
      emailVerifiedAt: users.emailVerifiedAt,
      mobile: users.mobileNumber,
      mobileVerifiedAt: users.mobileVerifiedAt,
      status: users.status,
      userUpdatedAt: users.updatedAt,
      createdAt: users.createdAt,
      lastLoginAt: users.lastLoginAt,
      profileId: patientProfiles.id,
      displayName: patientProfiles.displayName,
      dateOfBirth: patientProfiles.dateOfBirth,
      gender: patientProfiles.gender,
      emergencyContact: patientProfiles.emergencyContact,
      profileUpdatedAt: patientProfiles.updatedAt,
    })
    .from(users)
    .innerJoin(patientProfiles, eq(patientProfiles.userId, users.id))
    .where(
      and(
        eq(users.publicId, publicId),
        sql`exists (select 1 from ${appointments} where ${appointments.patientUserId} = ${users.id} and ${appointments.psychologistUserId} = ${psychologistUserId})`,
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function getPatientProfile(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  publicId: string,
): Promise<PatientProfileView | PatientFailure> {
  const auth = await authorize(ctx, principal);
  if (!auth.ok) return auth.failure;
  const patient = await findOwnPatient(ctx.db, auth.userId, publicId);
  if (!patient) return { ok: false, code: "NOT_FOUND", message: PATIENT_MESSAGES.notFound };
  const now = ctx.now();
  const mine = and(eq(appointments.patientUserId, patient.userId), eq(appointments.psychologistUserId, auth.userId));
  const history = await ctx.db
    .select({
      publicId: appointments.publicId,
      typeName: appointmentTypes.name,
      status: appointments.status,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      timezone: appointments.timezone,
    })
    .from(appointments)
    .innerJoin(appointmentTypes, eq(appointments.appointmentTypeId, appointmentTypes.id))
    .where(mine)
    .orderBy(desc(appointments.startsAt))
    .limit(PATIENT_HISTORY_LIMIT + 1);
  const [totals] = await ctx.db
    .select({
      total: count(),
      upcomingOpen: sql<number>`count(*) filter (where ${appointments.startsAt} >= ${ts(now)} and ${appointments.status} in (${sql.join(OPEN_STATUSES.map((s) => sql`${s}`), sql`, `)}))`,
    })
    .from(appointments)
    .where(mine);
  return {
    ok: true,
    publicId: patient.publicId,
    displayName: patient.displayName,
    email: patient.email,
    emailVerified: patient.emailVerifiedAt !== null,
    mobile: patient.mobile,
    mobileVerified: patient.mobileVerifiedAt !== null,
    dateOfBirth: patient.dateOfBirth,
    gender: patient.gender,
    emergencyContact: patient.emergencyContact,
    status: patient.status,
    registeredAt: patient.createdAt.toISOString(),
    lastLoginAt: patient.lastLoginAt ? patient.lastLoginAt.toISOString() : null,
    profileUpdatedAt: patient.profileUpdatedAt.toISOString(),
    statusUpdatedAt: patient.userUpdatedAt.toISOString(),
    appointmentCount: Number(totals?.total ?? 0),
    upcomingOpenCount: Number(totals?.upcomingOpen ?? 0),
    history: history.slice(0, PATIENT_HISTORY_LIMIT).map((row) => ({
      publicId: row.publicId,
      typeName: row.typeName,
      status: row.status,
      statusLabel: APPOINTMENT_STATUS_LABELS[row.status as keyof typeof APPOINTMENT_STATUS_LABELS] ?? row.status,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      timezone: row.timezone,
    })),
    historyTruncated: history.length > PATIENT_HISTORY_LIMIT,
    allowedStatusMoves: [...(ALLOWED_STATUS_MOVES[patient.status] ?? [])],
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Update profile
// ---------------------------------------------------------------------------------------------------------------------

const collapse = (value: string) => value.replace(/\s+/g, " ").trim();
const NO_CONTROL = /^[^\u0000-\u001f\u007f<>]*$/;

export const profileUpdateSchema = z.object({
  displayName: z
    .string()
    .transform(collapse)
    .pipe(z.string().min(2, "required").max(100, "too_long").regex(NO_CONTROL, "invalid_characters")),
  dateOfBirth: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : null))
    .refine((value) => value === null || /^\d{4}-\d{2}-\d{2}$/.test(value), "invalid_date"),
  gender: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : null))
    .refine((value) => value === null || (GENDER_OPTIONS as readonly string[]).includes(value), "invalid_option"),
  emergencyContact: z
    .string()
    .optional()
    .transform((value) => (value ? collapse(value) : null))
    .refine((value) => value === null || (value.length <= 200 && NO_CONTROL.test(value)), "invalid_text"),
  expectedUpdatedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "invalid_token"),
  acknowledgeDuplicate: z.boolean().default(false),
});

function validDateOfBirth(value: string | null, now: Date): boolean {
  if (value === null) return true;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return false;
  return parsed.getTime() <= now.getTime() && parsed.getUTCFullYear() >= 1900;
}

function issueFields(error: z.ZodError): string[] {
  return [...new Set(error.issues.map((issue) => String(issue.path[0] ?? "form")))];
}

async function withinLimit(ctx: IdentityContext, userId: string, ip: string | null | undefined, kind: string): Promise<boolean> {
  const limit = { max: 60, windowMs: 15 * 60 * 1000 };
  const user = await ctx.rateLimit.consume(`patient-${kind}-user:${userId}`, limit.max, limit.windowMs);
  const address = await ctx.rateLimit.consume(`patient-${kind}-ip:${ip?.trim() || "unknown"}`, limit.max, limit.windowMs);
  return user.allowed && address.allowed;
}

export async function updatePatientProfile(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  publicId: string,
  raw: unknown,
  ip?: string | null,
): Promise<{ ok: true; message: string; changed: string[]; profileUpdatedAt: string } | PatientFailure> {
  const auth = await authorize(ctx, principal);
  if (!auth.ok) return auth.failure;
  if (!(await withinLimit(ctx, auth.userId, ip, "write"))) {
    return { ok: false, code: "RATE_LIMITED", message: PATIENT_MESSAGES.rateLimited };
  }
  const parsed = profileUpdateSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, code: "VALIDATION", message: PATIENT_MESSAGES.invalid, fields: issueFields(parsed.error) };
  }
  const input = parsed.data;
  if (!validDateOfBirth(input.dateOfBirth, ctx.now())) {
    return { ok: false, code: "VALIDATION", message: PATIENT_MESSAGES.invalid, fields: ["dateOfBirth"] };
  }
  try {
    return await ctx.db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as IdentityDb;
      const patient = await findOwnPatient(tx, auth.userId, publicId);
      if (!patient) return { ok: false, code: "NOT_FOUND", message: PATIENT_MESSAGES.notFound } as PatientFailure;
      if (new Date(input.expectedUpdatedAt).getTime() !== patient.profileUpdatedAt.getTime()) {
        return { ok: false, code: "STALE", message: PATIENT_MESSAGES.stale } as PatientFailure;
      }
      const changed: string[] = [];
      if (input.displayName !== patient.displayName) changed.push("displayName");
      if (input.dateOfBirth !== (patient.dateOfBirth ?? null)) changed.push("dateOfBirth");
      if (input.gender !== (patient.gender ?? null)) changed.push("gender");
      if (input.emergencyContact !== (patient.emergencyContact ?? null)) changed.push("emergencyContact");
      if (changed.length === 0) {
        return { ok: true, message: PATIENT_MESSAGES.noChange, changed, profileUpdatedAt: patient.profileUpdatedAt.toISOString() } as const;
      }
      // Duplicate handling, limited to this psychologist's own patients: same name (case-insensitive) AND same date of birth.
      if ((changed.includes("displayName") || changed.includes("dateOfBirth")) && input.dateOfBirth !== null && !input.acknowledgeDuplicate) {
        const duplicates = await tx
          .select({ publicId: users.publicId })
          .from(patientProfiles)
          .innerJoin(users, eq(users.id, patientProfiles.userId))
          .where(
            and(
              ne(patientProfiles.userId, patient.userId),
              sql`lower(${patientProfiles.displayName}) = ${input.displayName.toLowerCase()}`,
              eq(patientProfiles.dateOfBirth, input.dateOfBirth),
              sql`exists (select 1 from ${appointments} where ${appointments.patientUserId} = ${users.id} and ${appointments.psychologistUserId} = ${auth.userId})`,
            ),
          )
          .limit(5);
        if (duplicates.length > 0) {
          return {
            ok: false,
            code: "DUPLICATE",
            message: PATIENT_MESSAGES.duplicate,
            detail: { duplicates: duplicates.map((row) => row.publicId) },
          } as PatientFailure;
        }
      }
      const now = ctx.now();
      const updated = await tx
        .update(patientProfiles)
        .set({
          displayName: input.displayName,
          dateOfBirth: input.dateOfBirth,
          gender: input.gender,
          emergencyContact: input.emergencyContact,
          // strictly increasing, so two edits within one clock tick still change the concurrency token
          updatedAt: sql`greatest(${ts(now)}, ${patientProfiles.updatedAt} + interval '1 millisecond')`,
        })
        .where(and(eq(patientProfiles.id, patient.profileId), eq(patientProfiles.updatedAt, patient.profileUpdatedAt)))
        .returning({ id: patientProfiles.id, updatedAt: patientProfiles.updatedAt });
      if (updated.length !== 1) return { ok: false, code: "STALE", message: PATIENT_MESSAGES.stale } as PatientFailure;
      await appendAuditLog(ctx, {
        actorUserId: auth.userId,
        action: "PATIENT_PROFILE_UPDATED",
        targetType: "patient",
        targetId: patient.publicId,
        result: "SUCCESS",
        metadata: { fields: changed, duplicateAcknowledged: input.acknowledgeDuplicate },
        db: tx,
      });
      return { ok: true, message: PATIENT_MESSAGES.saved, changed, profileUpdatedAt: updated[0].updatedAt.toISOString() } as const;
    });
  } catch {
    return { ok: false, code: "FAILED", message: PATIENT_MESSAGES.failed };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Status and lifecycle
// ---------------------------------------------------------------------------------------------------------------------

export const statusChangeSchema = z.object({
  to: z.enum(["ACTIVE", "SUSPENDED", "DISABLED"]),
  reason: z.enum(STATUS_REASONS).optional(),
  expectedUpdatedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "invalid_token"),
  acknowledgeUpcoming: z.boolean().default(false),
});

export async function changePatientStatus(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  publicId: string,
  raw: unknown,
  ip?: string | null,
): Promise<{ ok: true; message: string; from: string; to: string; statusUpdatedAt: string } | PatientFailure> {
  const auth = await authorize(ctx, principal);
  if (!auth.ok) return auth.failure;
  if (!(await withinLimit(ctx, auth.userId, ip, "status"))) {
    return { ok: false, code: "RATE_LIMITED", message: PATIENT_MESSAGES.rateLimited };
  }
  const parsed = statusChangeSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, code: "VALIDATION", message: PATIENT_MESSAGES.invalid, fields: issueFields(parsed.error) };
  }
  const input = parsed.data;
  // Suspending or archiving needs a reason code; reactivating does not.
  if (input.to !== "ACTIVE" && !input.reason) {
    return { ok: false, code: "VALIDATION", message: PATIENT_MESSAGES.invalid, fields: ["reason"] };
  }
  try {
    const outcome = await ctx.db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as IdentityDb;
      const patient = await findOwnPatient(tx, auth.userId, publicId);
      if (!patient) return { ok: false, code: "NOT_FOUND", message: PATIENT_MESSAGES.notFound } as PatientFailure;
      if (new Date(input.expectedUpdatedAt).getTime() !== patient.userUpdatedAt.getTime()) {
        return { ok: false, code: "STALE", message: PATIENT_MESSAGES.stale } as PatientFailure;
      }
      if (!(ALLOWED_STATUS_MOVES[patient.status] ?? []).includes(input.to)) {
        return { ok: false, code: "NOT_ALLOWED", message: PATIENT_MESSAGES.notAllowed } as PatientFailure;
      }
      const now = ctx.now();
      let upcoming = 0;
      if (input.to !== "ACTIVE") {
        const [row] = await tx
          .select({ value: count() })
          .from(appointments)
          .where(
            and(
              eq(appointments.patientUserId, patient.userId),
              eq(appointments.psychologistUserId, auth.userId),
              gte(appointments.startsAt, now),
              inArray(appointments.status, [...OPEN_STATUSES]),
            ),
          );
        upcoming = Number(row?.value ?? 0);
        if (upcoming > 0 && !input.acknowledgeUpcoming) {
          return { ok: false, code: "UPCOMING_APPOINTMENTS", message: PATIENT_MESSAGES.upcoming, detail: { upcoming } } as PatientFailure;
        }
      }
      const updated = await tx
        .update(users)
        .set({ status: input.to, updatedAt: sql`greatest(${ts(now)}, ${users.updatedAt} + interval '1 millisecond')` })
        .where(and(eq(users.id, patient.userId), eq(users.updatedAt, patient.userUpdatedAt), eq(users.status, patient.status)))
        .returning({ id: users.id, updatedAt: users.updatedAt });
      if (updated.length !== 1) return { ok: false, code: "STALE", message: PATIENT_MESSAGES.stale } as PatientFailure;
      await appendAuditLog(ctx, {
        actorUserId: auth.userId,
        action: "PATIENT_STATUS_CHANGED",
        targetType: "patient",
        targetId: patient.publicId,
        result: "SUCCESS",
        metadata: { from: patient.status, to: input.to, reasonCode: input.reason ?? null, upcomingOpenAppointments: upcoming },
        db: tx,
      });
      return { ok: true, message: PATIENT_MESSAGES.statusChanged, from: patient.status, to: input.to, statusUpdatedAt: updated[0].updatedAt.toISOString(), userId: patient.userId } as const;
    });
    if (!outcome.ok) return outcome;
    // A suspended or archived patient must not keep a working session. Appointments are NOT touched here.
    if (outcome.to !== "ACTIVE") await revokeAllUserSessions(ctx, outcome.userId);
    return { ok: true, message: outcome.message, from: outcome.from, to: outcome.to, statusUpdatedAt: outcome.statusUpdatedAt };
  } catch {
    return { ok: false, code: "FAILED", message: PATIENT_MESSAGES.failed };
  }
}

