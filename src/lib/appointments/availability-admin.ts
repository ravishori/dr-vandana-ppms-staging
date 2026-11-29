import { createHash } from "node:crypto";

import { and, asc, eq, gt, inArray } from "drizzle-orm";

import {
  availabilityChangeSchema,
  MAX_ADVANCE_DAYS_LIMIT,
  MAX_FUTURE_EXCEPTIONS,
  type AvailabilityChange,
} from "@/lib/appointments/availability-admin-schemas";
import {
  resolvePracticeWindows,
  type AvailabilityExceptionInput,
  type PracticeHourInput,
} from "@/lib/appointments/availability";
import { APPOINTMENT_RATE_LIMITS, APPOINTMENT_SAFE_MESSAGES, BLOCKING_STATUSES, PRACTICE_TIMEZONE } from "@/lib/appointments/constants";
import type { AppointmentQueryDb } from "@/lib/appointments/db-types";
import { authorizePracticePsychologist } from "@/lib/appointments/lifecycle";
import { lockPsychologistCalendar } from "@/lib/appointments/lock";
import {
  appointments,
  appointmentTypes,
  availabilityExceptions,
  practiceAppointmentSettings,
  practiceHourBreaks,
  practiceHours,
} from "@/lib/appointments/schema";
import {
  addLocalDays,
  formatLocalDate,
  instantToZonedCivil,
  isCivilDateAfter,
  parseLocalDate,
} from "@/lib/appointments/timezone";
import { appendAuditLog } from "@/lib/identity/audit";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";
import { generatePublicId, generateUuid } from "@/lib/identity/crypto";
import type { IdentityDb } from "@/lib/identity/db";
import { logStructured } from "@/lib/observability/logger";

/**
 * M14 S2 - availability configuration service (backend only; no UI yet).
 *
 * Guarantees, each covered by availability-admin.test.ts:
 *  - every operation authorizes server-side (PSYCHOLOGIST + MANAGE_APPOINTMENT_SETTINGS + active user);
 *  - every query is scoped to the authenticated psychologist; no psychologist id is accepted from callers;
 *  - every write goes through `submit`, which takes the existing per-psychologist calendar lock BEFORE reading configuration;
 *  - conflicts with existing appointments are recomputed INSIDE the saving transaction, after the lock; the
 *    acknowledgement token is bound to the exact conflict set, so a stale preview is never trusted;
 *  - the configuration write and its audit row are one transaction (audit failure rolls the change back);
 *  - appointment rows are never inserted, updated or deleted here: existing bookings keep their stored times;
 *  - every write input is validated by zod (availability-admin-schemas.ts).
 */

export const ADMIN_SAFE_MESSAGES = {
  unauthenticated: "Please sign in to continue.",
  forbidden: "You do not have access to that.",
  invalid: "Some values are not valid. Please check them and try again.",
  notFound: "That item could not be found.",
  duplicate: "That entry already exists.",
  stale: "This was changed elsewhere. Please reload the page and try again.",
  rateLimited: APPOINTMENT_SAFE_MESSAGES.rateLimited,
  limit: "There are too many entries. Please remove some before adding more.",
  outOfRange: "That date or time is outside the allowed range.",
  conflicts:
    "This change affects existing appointments. Review them and confirm to continue; no appointment will be changed or cancelled.",
  failed: "Your change could not be saved. Nothing was changed.",
  saved: "Saved.",
} as const;

export type AdminFailureCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "VALIDATION"
  | "NOT_FOUND"
  | "DUPLICATE"
  | "STALE"
  | "RATE_LIMITED"
  | "LIMIT_EXCEEDED"
  | "OUT_OF_RANGE"
  | "CONFLICT_ACK_REQUIRED"
  | "FAILED";

export type ConflictKind =
  | "OUTSIDE_WORKING_WINDOWS"
  | "STORED_LENGTH_DIFFERS"
  | "STORED_BUFFER_DIFFERS"
  | "TYPE_DEACTIVATED"
  | "PROPOSED_TIME_OUTSIDE_WORKING_WINDOWS";

/** Operational data only: no patient identity, email or notes. */
export type ConflictView = {
  publicId: string;
  status: string;
  start: string;
  end: string;
  kind: ConflictKind;
};

export type AdminFailure = {
  ok: false;
  code: AdminFailureCode;
  message: string;
  issues?: { path: string }[];
  conflicts?: ConflictView[];
  acknowledgementToken?: string;
};

export type AdminSuccess = {
  ok: true;
  message: string;
  acknowledgedConflicts: number;
  conflicts: ConflictView[];
  appointmentTypePublicId?: string;
};

export type AdminPreview = { ok: true; conflicts: ConflictView[]; acknowledgementToken: string };

export const AVAILABILITY_AUDIT_ACTIONS = [
  "AVAILABILITY_HOURS_UPDATED",
  "AVAILABILITY_EXCEPTION_ADDED",
  "AVAILABILITY_EXCEPTION_REMOVED",
  "AVAILABILITY_RULES_UPDATED",
  "APPOINTMENT_TYPE_SAVED",
  "APPOINTMENT_TYPE_ACTIVE_CHANGED",
  "AVAILABILITY_CHANGE_DENIED",
] as const;

// ---------------------------------------------------------------- configuration model

type HourRow = {
  id: string;
  dayOfWeek: number;
  opensLocal: string;
  closesLocal: string;
  active: boolean;
  breaks: { startsLocal: string; endsLocal: string }[];
  updatedAt: Date | null;
};
type ExceptionRow = {
  id: string;
  kind: string;
  localDate: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  opensLocal: string | null;
  closesLocal: string | null;
  note: string | null;
};
type SettingsRow = {
  slotGranularityMinutes: number | null;
  minimumNoticeMinutes: number | null;
  maximumAdvanceDays: number | null;
  cancellationMinimumNoticeMinutes: number | null;
  updatedAt: Date | null;
} | null;
type TypeRow = {
  id: string;
  publicId: string;
  name: string;
  description: string;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  active: boolean;
  updatedAt: Date | null;
};
type Config = { hours: HourRow[]; exceptions: ExceptionRow[]; settings: SettingsRow; types: TypeRow[] };
type ActiveAppointment = {
  publicId: string;
  status: string;
  startsAt: Date;
  endsAt: Date;
  occupiedStartsAt: Date;
  occupiedEndsAt: Date;
  version: number;
  appointmentTypeId: string;
  proposedStartsAt: Date | null;
  proposedEndsAt: Date | null;
};

export type AvailabilityConfigView = {
  today: string;
  weeklyHours: { dayOfWeek: number; active: boolean; opensLocal: string; closesLocal: string; breaks: { startsLocal: string; endsLocal: string }[]; revision: string }[];
  exceptions: { id: string; kind: string; localDate: string | null; startsAt: string | null; endsAt: string | null; opensLocal: string | null; closesLocal: string | null; note: string | null }[];
  bookingRules: { slotGranularityMinutes: number | null; minimumNoticeMinutes: number | null; maximumAdvanceDays: number | null; cancellationMinimumNoticeMinutes: number | null; revision: string };
  appointmentTypes: { publicId: string; name: string; description: string; durationMinutes: number; bufferBeforeMinutes: number; bufferAfterMinutes: number; active: boolean; revision: string }[];
};

class AdminError extends Error {
  constructor(
    readonly code: AdminFailureCode,
    readonly failure: Partial<AdminFailure> = {},
  ) {
    super(code);
    this.name = "AdminError";
  }
}

function hm(value: string): string {
  return value.slice(0, 5);
}

function asIdentityDb(db: unknown): IdentityDb {
  return db as IdentityDb;
}

// ---------------------------------------------------------------- loading (always scoped to one psychologist)

async function loadConfig(db: AppointmentQueryDb, userId: string): Promise<Config> {
  const hourRows = await db.select().from(practiceHours).where(eq(practiceHours.psychologistUserId, userId));
  const ids = hourRows.map((row) => row.id);
  const breakRows =
    ids.length === 0 ? [] : await db.select().from(practiceHourBreaks).where(inArray(practiceHourBreaks.practiceHourId, ids));
  const exceptionRows = await db
    .select()
    .from(availabilityExceptions)
    .where(eq(availabilityExceptions.psychologistUserId, userId));
  const [settings] = await db
    .select()
    .from(practiceAppointmentSettings)
    .where(eq(practiceAppointmentSettings.psychologistUserId, userId))
    .limit(1);
  const typeRows = await db.select().from(appointmentTypes).where(eq(appointmentTypes.psychologistUserId, userId));
  return {
    hours: hourRows
      .map((row) => ({
        id: row.id,
        dayOfWeek: row.dayOfWeek,
        opensLocal: hm(row.opensLocal),
        closesLocal: hm(row.closesLocal),
        active: row.active,
        updatedAt: row.updatedAt,
        breaks: breakRows
          .filter((b) => b.practiceHourId === row.id)
          .map((b) => ({ startsLocal: hm(b.startsLocal), endsLocal: hm(b.endsLocal) }))
          .sort((a, b) => a.startsLocal.localeCompare(b.startsLocal)),
      }))
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek),
    exceptions: exceptionRows.map((row) => ({
      id: row.id,
      kind: row.kind,
      localDate: row.localDate,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      opensLocal: row.opensLocal ? hm(row.opensLocal) : null,
      closesLocal: row.closesLocal ? hm(row.closesLocal) : null,
      note: row.note,
    })),
    settings: settings
      ? {
          slotGranularityMinutes: settings.slotGranularityMinutes,
          minimumNoticeMinutes: settings.minimumNoticeMinutes,
          maximumAdvanceDays: settings.maximumAdvanceDays,
          cancellationMinimumNoticeMinutes: settings.cancellationMinimumNoticeMinutes,
          updatedAt: settings.updatedAt,
        }
      : null,
    types: typeRows.map((row) => ({
      id: row.id,
      publicId: row.publicId,
      name: row.name,
      description: row.description,
      durationMinutes: row.durationMinutes,
      bufferBeforeMinutes: row.bufferBeforeMinutes,
      bufferAfterMinutes: row.bufferAfterMinutes,
      active: row.active,
      updatedAt: row.updatedAt,
    })),
  };
}

async function loadActiveAppointments(db: AppointmentQueryDb, userId: string, now: Date): Promise<ActiveAppointment[]> {
  return db
    .select({
      publicId: appointments.publicId,
      status: appointments.status,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      occupiedStartsAt: appointments.occupiedStartsAt,
      occupiedEndsAt: appointments.occupiedEndsAt,
      version: appointments.version,
      appointmentTypeId: appointments.appointmentTypeId,
      proposedStartsAt: appointments.proposedStartsAt,
      proposedEndsAt: appointments.proposedEndsAt,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.psychologistUserId, userId),
        inArray(appointments.status, [...BLOCKING_STATUSES]),
        gt(appointments.endsAt, now),
      ),
    )
    .orderBy(asc(appointments.startsAt), asc(appointments.publicId));
}

// ---------------------------------------------------------------- optimistic concurrency (revisions)

/** A revision is the row's `updated_at` instant, or "none" when the row does not exist yet. */
export function revisionOf(updatedAt: Date | null | undefined): string {
  return updatedAt ? updatedAt.toISOString() : "none";
}

function assertRevision(expected: string | undefined, actual: string): void {
  if (expected !== undefined && expected !== actual) {
    throw new AdminError("STALE", { message: ADMIN_SAFE_MESSAGES.stale });
  }
}

// ---------------------------------------------------------------- conflict computation (pure)

function windowsFor(config: Config, startsAt: Date) {
  const civil = instantToZonedCivil(startsAt, PRACTICE_TIMEZONE);
  const hours: PracticeHourInput[] = config.hours.map((row) => ({
    dayOfWeek: row.dayOfWeek,
    opensLocal: row.opensLocal,
    closesLocal: row.closesLocal,
    active: row.active,
    breaks: row.breaks,
  }));
  const exceptions: AvailabilityExceptionInput[] = config.exceptions.map((row) => ({
    kind: row.kind as AvailabilityExceptionInput["kind"],
    localDate: row.localDate,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    opensLocal: row.opensLocal,
    closesLocal: row.closesLocal,
  }));
  return resolvePracticeWindows({ year: civil.year, month: civil.month, day: civil.day }, { hours, exceptions }, PRACTICE_TIMEZONE);
}

function outsideWindowIds(config: Config, list: ActiveAppointment[]): Set<string> {
  const outside = new Set<string>();
  for (const appointment of list) {
    const fits = windowsFor(config, appointment.startsAt).some(
      (window) => appointment.startsAt >= window.start && appointment.endsAt <= window.end,
    );
    if (!fits) outside.add(appointment.publicId);
  }
  return outside;
}

function view(appointment: ActiveAppointment, kind: ConflictKind): ConflictView {
  return {
    publicId: appointment.publicId,
    status: appointment.status,
    start: appointment.startsAt.toISOString(),
    end: appointment.endsAt.toISOString(),
    kind,
  };
}

/** Conflicts INTRODUCED by the change (appointments already outside the old windows are not re-reported). */
function conflictsFor(current: Config, next: Config, change: AvailabilityChange, list: ActiveAppointment[]): ConflictView[] {
  const conflicts: ConflictView[] = [];
  if (change.type === "WEEKLY_HOURS" || change.type === "EXCEPTION_ADD" || change.type === "EXCEPTION_REMOVE") {
    const before = outsideWindowIds(current, list);
    const after = outsideWindowIds(next, list);
    for (const appointment of list) {
      if (after.has(appointment.publicId) && !before.has(appointment.publicId)) {
        conflicts.push(view(appointment, "OUTSIDE_WORKING_WINDOWS"));
      }
    }
    // A pending reschedule proposal is validated against the CURRENT configuration when it is accepted, so a proposal that
    // falls outside the new windows would later fail at acceptance. Warn about it now (the proposal itself is never changed).
    const proposals = list
      .filter((row) => row.proposedStartsAt && row.proposedEndsAt)
      .map((row) => ({ ...row, startsAt: row.proposedStartsAt as Date, endsAt: row.proposedEndsAt as Date }));
    const proposalBefore = outsideWindowIds(current, proposals);
    const proposalAfter = outsideWindowIds(next, proposals);
    for (const proposal of proposals) {
      if (proposalAfter.has(proposal.publicId) && !proposalBefore.has(proposal.publicId)) {
        conflicts.push(view(proposal, "PROPOSED_TIME_OUTSIDE_WORKING_WINDOWS"));
      }
    }
  }
  if (change.type === "APPOINTMENT_TYPE_SAVE" || change.type === "APPOINTMENT_TYPE_ACTIVE") {
    const before = current.types.find((row) => row.publicId === ("publicId" in change ? change.publicId : undefined));
    const after = next.types.find((row) => row.publicId === ("publicId" in change ? change.publicId : undefined));
    if (before && after) {
      for (const appointment of list.filter((row) => row.appointmentTypeId === before.id)) {
        const length = (appointment.endsAt.getTime() - appointment.startsAt.getTime()) / 60_000;
        const bufferBefore = (appointment.startsAt.getTime() - appointment.occupiedStartsAt.getTime()) / 60_000;
        const bufferAfter = (appointment.occupiedEndsAt.getTime() - appointment.endsAt.getTime()) / 60_000;
        if (before.durationMinutes !== after.durationMinutes && length !== after.durationMinutes) {
          conflicts.push(view(appointment, "STORED_LENGTH_DIFFERS"));
        }
        if (
          (before.bufferBeforeMinutes !== after.bufferBeforeMinutes || before.bufferAfterMinutes !== after.bufferAfterMinutes) &&
          (bufferBefore !== after.bufferBeforeMinutes || bufferAfter !== after.bufferAfterMinutes)
        ) {
          conflicts.push(view(appointment, "STORED_BUFFER_DIFFERS"));
        }
        if (before.active && !after.active) {
          conflicts.push(view(appointment, "TYPE_DEACTIVATED"));
        }
      }
    }
  }
  return conflicts.sort((a, b) => `${a.publicId}:${a.kind}`.localeCompare(`${b.publicId}:${b.kind}`));
}

function acknowledgementToken(userId: string, change: AvailabilityChange, conflicts: ConflictView[], list: ActiveAppointment[]): string {
  const versions = new Map(list.map((row) => [row.publicId, row.version]));
  const payload = JSON.stringify([
    userId,
    change,
    conflicts.map((row) => [row.publicId, row.kind, row.status, row.start, row.end, versions.get(row.publicId) ?? 0]),
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

// ---------------------------------------------------------------- planning (validation against stored state + pure next config)

type Plan = {
  next: Config;
  audit: { action: (typeof AVAILABILITY_AUDIT_ACTIONS)[number]; metadata: Record<string, unknown> };
  persist: (db: IdentityDb) => Promise<{ appointmentTypePublicId?: string } | void>;
};

function planChange(userId: string, config: Config, change: AvailabilityChange, now: Date): Plan {
  const today = parseLocalDate(formatLocalDate(now, PRACTICE_TIMEZONE));
  if (!today) throw new AdminError("FAILED");
  const horizon = addLocalDays(today, MAX_ADVANCE_DAYS_LIMIT);

  switch (change.type) {
    case "WEEKLY_HOURS": {
      const breaks = [...change.breaks].sort((a, b) => a.startsLocal.localeCompare(b.startsLocal));
      const existing = config.hours.find((row) => row.dayOfWeek === change.dayOfWeek);
      assertRevision(change.expectedRevision, revisionOf(existing?.updatedAt));
      const id = existing?.id ?? generateUuid();
      const row: HourRow = { id, dayOfWeek: change.dayOfWeek, opensLocal: change.opensLocal, closesLocal: change.closesLocal, active: change.active, breaks, updatedAt: now };
      return {
        next: { ...config, hours: [...config.hours.filter((h) => h.dayOfWeek !== change.dayOfWeek), row].sort((a, b) => a.dayOfWeek - b.dayOfWeek) },
        audit: { action: "AVAILABILITY_HOURS_UPDATED", metadata: { dayOfWeek: change.dayOfWeek, active: change.active, breakCount: breaks.length } },
        persist: async (db) => {
          if (existing) {
            await db
              .update(practiceHours)
              .set({ opensLocal: change.opensLocal, closesLocal: change.closesLocal, active: change.active, updatedAt: now })
              .where(and(eq(practiceHours.id, id), eq(practiceHours.psychologistUserId, userId)));
            await db.delete(practiceHourBreaks).where(eq(practiceHourBreaks.practiceHourId, id));
          } else {
            await db.insert(practiceHours).values({
              id,
              psychologistUserId: userId,
              dayOfWeek: change.dayOfWeek,
              opensLocal: change.opensLocal,
              closesLocal: change.closesLocal,
              active: change.active,
              createdAt: now,
              updatedAt: now,
            });
          }
          for (const b of breaks) {
            await db.insert(practiceHourBreaks).values({ id: generateUuid(), practiceHourId: id, startsLocal: b.startsLocal, endsLocal: b.endsLocal });
          }
        },
      };
    }
    case "EXCEPTION_ADD": {
      if (change.kind !== "UNAVAILABLE_PERIOD") {
        const date = parseLocalDate(change.localDate ?? "");
        if (!date || formatLocalDate(now, PRACTICE_TIMEZONE) > (change.localDate as string) || isCivilDateAfter(date, horizon)) {
          throw new AdminError("OUT_OF_RANGE", { message: ADMIN_SAFE_MESSAGES.outOfRange });
        }
        if (change.kind === "FULL_DAY_CLOSURE" && config.exceptions.some((e) => e.kind === "FULL_DAY_CLOSURE" && e.localDate === change.localDate)) {
          throw new AdminError("DUPLICATE", { message: ADMIN_SAFE_MESSAGES.duplicate });
        }
      } else {
        const start = new Date(change.startsAt as string);
        const end = new Date(change.endsAt as string);
        const limit = new Date(now.getTime() + MAX_ADVANCE_DAYS_LIMIT * 86_400_000);
        if (end <= now || start > limit) {
          throw new AdminError("OUT_OF_RANGE", { message: ADMIN_SAFE_MESSAGES.outOfRange });
        }
      }
      const sameInstant = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
      const candidateStart = change.kind === "UNAVAILABLE_PERIOD" ? new Date(change.startsAt as string) : null;
      const candidateEnd = change.kind === "UNAVAILABLE_PERIOD" ? new Date(change.endsAt as string) : null;
      if (
        config.exceptions.some(
          (e) =>
            e.kind === change.kind &&
            e.localDate === (change.kind === "UNAVAILABLE_PERIOD" ? null : (change.localDate as string)) &&
            e.opensLocal === (change.kind === "CUSTOM_AVAILABILITY" ? (change.opensLocal as string) : null) &&
            e.closesLocal === (change.kind === "CUSTOM_AVAILABILITY" ? (change.closesLocal as string) : null) &&
            sameInstant(e.startsAt, candidateStart) &&
            sameInstant(e.endsAt, candidateEnd),
        )
      ) {
        throw new AdminError("DUPLICATE", { message: ADMIN_SAFE_MESSAGES.duplicate });
      }
      const todayKey = formatLocalDate(now, PRACTICE_TIMEZONE);
      const futureCount = config.exceptions.filter((e) => (e.localDate ? e.localDate >= todayKey : (e.endsAt ?? now) > now)).length;
      if (futureCount >= MAX_FUTURE_EXCEPTIONS) {
        throw new AdminError("LIMIT_EXCEEDED", { message: ADMIN_SAFE_MESSAGES.limit });
      }
      const row: ExceptionRow = {
        id: generateUuid(),
        kind: change.kind,
        localDate: change.kind === "UNAVAILABLE_PERIOD" ? null : (change.localDate as string),
        startsAt: change.kind === "UNAVAILABLE_PERIOD" ? new Date(change.startsAt as string) : null,
        endsAt: change.kind === "UNAVAILABLE_PERIOD" ? new Date(change.endsAt as string) : null,
        opensLocal: change.kind === "CUSTOM_AVAILABILITY" ? (change.opensLocal as string) : null,
        closesLocal: change.kind === "CUSTOM_AVAILABILITY" ? (change.closesLocal as string) : null,
        note: change.note ?? null,
      };
      return {
        next: { ...config, exceptions: [...config.exceptions, row] },
        audit: { action: "AVAILABILITY_EXCEPTION_ADDED", metadata: { kind: change.kind, localDate: row.localDate } },
        persist: async (db) => {
          await db.insert(availabilityExceptions).values({
            id: row.id,
            psychologistUserId: userId,
            kind: row.kind,
            localDate: row.localDate,
            startsAt: row.startsAt,
            endsAt: row.endsAt,
            opensLocal: row.opensLocal,
            closesLocal: row.closesLocal,
            note: row.note,
            createdAt: now,
          });
        },
      };
    }
    case "EXCEPTION_REMOVE": {
      const existing = config.exceptions.find((row) => row.id === change.exceptionId);
      if (!existing) throw new AdminError("NOT_FOUND", { message: ADMIN_SAFE_MESSAGES.notFound });
      return {
        next: { ...config, exceptions: config.exceptions.filter((row) => row.id !== change.exceptionId) },
        audit: { action: "AVAILABILITY_EXCEPTION_REMOVED", metadata: { kind: existing.kind, localDate: existing.localDate } },
        persist: async (db) => {
          await db
            .delete(availabilityExceptions)
            .where(and(eq(availabilityExceptions.id, change.exceptionId), eq(availabilityExceptions.psychologistUserId, userId)));
        },
      };
    }
    case "BOOKING_RULES": {
      assertRevision(change.expectedRevision, revisionOf(config.settings?.updatedAt));
      const next: NonNullable<SettingsRow> = {
        slotGranularityMinutes: change.slotGranularityMinutes,
        minimumNoticeMinutes: change.minimumNoticeMinutes,
        maximumAdvanceDays: change.maximumAdvanceDays,
        cancellationMinimumNoticeMinutes: change.cancellationMinimumNoticeMinutes,
        updatedAt: now,
      };
      return {
        next: { ...config, settings: next },
        audit: { action: "AVAILABILITY_RULES_UPDATED", metadata: { slotGranularityMinutes: next.slotGranularityMinutes, minimumNoticeMinutes: next.minimumNoticeMinutes, maximumAdvanceDays: next.maximumAdvanceDays, cancellationMinimumNoticeMinutes: next.cancellationMinimumNoticeMinutes } },
        persist: async (db) => {
          if (config.settings) {
            await db.update(practiceAppointmentSettings).set({ slotGranularityMinutes: next.slotGranularityMinutes, minimumNoticeMinutes: next.minimumNoticeMinutes, maximumAdvanceDays: next.maximumAdvanceDays, cancellationMinimumNoticeMinutes: next.cancellationMinimumNoticeMinutes, updatedAt: now }).where(eq(practiceAppointmentSettings.psychologistUserId, userId));
          } else {
            await db.insert(practiceAppointmentSettings).values({ psychologistUserId: userId, timezone: PRACTICE_TIMEZONE, slotGranularityMinutes: next.slotGranularityMinutes, minimumNoticeMinutes: next.minimumNoticeMinutes, maximumAdvanceDays: next.maximumAdvanceDays, cancellationMinimumNoticeMinutes: next.cancellationMinimumNoticeMinutes, createdAt: now, updatedAt: now });
          }
        },
      };
    }
    case "APPOINTMENT_TYPE_SAVE": {
      const existing = change.publicId ? config.types.find((row) => row.publicId === change.publicId) : undefined;
      if (change.publicId && !existing) throw new AdminError("NOT_FOUND", { message: ADMIN_SAFE_MESSAGES.notFound });
      if (existing) assertRevision(change.expectedRevision, revisionOf(existing.updatedAt));
      if (config.types.some((row) => row.id !== existing?.id && row.name.trim().toLowerCase() === change.name.trim().toLowerCase())) {
        throw new AdminError("DUPLICATE", { message: ADMIN_SAFE_MESSAGES.duplicate });
      }
      const publicId = existing?.publicId ?? generatePublicId("ATY");
      const row: TypeRow = {
        id: existing?.id ?? generateUuid(),
        publicId,
        name: change.name,
        description: change.description,
        durationMinutes: change.durationMinutes,
        bufferBeforeMinutes: change.bufferBeforeMinutes,
        bufferAfterMinutes: change.bufferAfterMinutes,
        active: change.active ?? existing?.active ?? true,
        updatedAt: now,
      };
      return {
        next: { ...config, types: [...config.types.filter((t) => t.publicId !== publicId), row] },
        audit: { action: "APPOINTMENT_TYPE_SAVED", metadata: { created: !existing, durationMinutes: row.durationMinutes, bufferBefore: row.bufferBeforeMinutes, bufferAfter: row.bufferAfterMinutes, active: row.active } },
        persist: async (db) => {
          if (existing) {
            await db
              .update(appointmentTypes)
              .set({ name: row.name, description: row.description, durationMinutes: row.durationMinutes, bufferBeforeMinutes: row.bufferBeforeMinutes, bufferAfterMinutes: row.bufferAfterMinutes, active: row.active, updatedAt: now })
              .where(and(eq(appointmentTypes.id, row.id), eq(appointmentTypes.psychologistUserId, userId)));
          } else {
            await db.insert(appointmentTypes).values({
              id: row.id,
              publicId,
              psychologistUserId: userId,
              name: row.name,
              description: row.description,
              durationMinutes: row.durationMinutes,
              bufferBeforeMinutes: row.bufferBeforeMinutes,
              bufferAfterMinutes: row.bufferAfterMinutes,
              active: row.active,
              createdAt: now,
              updatedAt: now,
            });
          }
          return { appointmentTypePublicId: publicId };
        },
      };
    }
    case "APPOINTMENT_TYPE_ACTIVE": {
      const existing = config.types.find((row) => row.publicId === change.publicId);
      if (!existing) throw new AdminError("NOT_FOUND", { message: ADMIN_SAFE_MESSAGES.notFound });
      assertRevision(change.expectedRevision, revisionOf(existing.updatedAt));
      return {
        next: { ...config, types: config.types.map((row) => (row.publicId === change.publicId ? { ...row, active: change.active, updatedAt: now } : row)) },
        audit: { action: "APPOINTMENT_TYPE_ACTIVE_CHANGED", metadata: { active: change.active } },
        persist: async (db) => {
          await db
            .update(appointmentTypes)
            .set({ active: change.active, updatedAt: now })
            .where(and(eq(appointmentTypes.id, existing.id), eq(appointmentTypes.psychologistUserId, userId)));
          return { appointmentTypePublicId: existing.publicId };
        },
      };
    }
  }
}

// ---------------------------------------------------------------- the single write path

function issuesOf(error: { issues: readonly { path: readonly PropertyKey[] }[] }): { path: string }[] {
  return error.issues.map((issue) => ({ path: issue.path.map(String).join(".") }));
}

async function authorize(ctx: IdentityContext, principal: AuthorizationPrincipal | null) {
  const authorized = await authorizePracticePsychologist(ctx, principal);
  if (!authorized.ok) {
    if (principal && authorized.code === "FORBIDDEN") {
      try {
        await appendAuditLog(ctx, { actorUserId: principal.userId, action: "AVAILABILITY_CHANGE_DENIED", targetType: "availability", result: "DENIED", metadata: { reason: "FORBIDDEN" } });
      } catch {
        // denial logging is best effort; the refusal itself never depends on it
      }
    }
    return {
      ok: false as const,
      failure: {
        ok: false as const,
        code: (authorized.code === "UNAUTHENTICATED" ? "UNAUTHENTICATED" : "FORBIDDEN") as AdminFailureCode,
        message: authorized.code === "UNAUTHENTICATED" ? ADMIN_SAFE_MESSAGES.unauthenticated : ADMIN_SAFE_MESSAGES.forbidden,
      },
    };
  }
  return { ok: true as const, userId: authorized.principal.userId };
}

async function withinLimit(
  ctx: IdentityContext,
  userId: string,
  ipAddress: string | null | undefined,
  kind: "write" | "preview",
): Promise<boolean> {
  const limit = kind === "write" ? APPOINTMENT_RATE_LIMITS.availabilityWrite : APPOINTMENT_RATE_LIMITS.availabilityPreview;
  const user = await ctx.rateLimit.consume(`availability-${kind}-user:${userId}`, limit.max, limit.windowMs);
  const ip = await ctx.rateLimit.consume(`availability-${kind}-ip:${ipAddress?.trim() || "unknown"}`, limit.max, limit.windowMs);
  return user.allowed && ip.allowed;
}

async function submit(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  rawChange: unknown,
  acknowledgementTokenInput: string | null | undefined,
  ipAddress?: string | null,
): Promise<AdminSuccess | AdminFailure> {
  const auth = await authorize(ctx, principal);
  if (!auth.ok) return auth.failure;
  if (!(await withinLimit(ctx, auth.userId, ipAddress, "write"))) {
    return { ok: false, code: "RATE_LIMITED", message: ADMIN_SAFE_MESSAGES.rateLimited };
  }
  const parsed = availabilityChangeSchema.safeParse(rawChange);
  if (!parsed.success) {
    return { ok: false, code: "VALIDATION", message: ADMIN_SAFE_MESSAGES.invalid, issues: issuesOf(parsed.error) };
  }
  const change = parsed.data;
  const userId = auth.userId;
  try {
    return await ctx.db.transaction(async (rawTx) => {
      const tx = asIdentityDb(rawTx);
      // 1. The existing per-psychologist calendar lock comes FIRST: bookings take the same lock before they read configuration.
      await lockPsychologistCalendar(tx, userId);
      // 2. Everything below is read and decided under that lock.
      const now = ctx.now();
      const current = await loadConfig(tx, userId);
      const plan = planChange(userId, current, change, now);
      const active = await loadActiveAppointments(tx, userId, now);
      const conflicts = conflictsFor(current, plan.next, change, active);
      const token = acknowledgementToken(userId, change, conflicts, active);
      if (conflicts.length > 0 && acknowledgementTokenInput !== token) {
        // Stale or missing acknowledgement: nothing has been written; return the FRESH set and token.
        return { ok: false, code: "CONFLICT_ACK_REQUIRED", message: ADMIN_SAFE_MESSAGES.conflicts, conflicts, acknowledgementToken: token } satisfies AdminFailure;
      }
      const persisted = (await plan.persist(tx)) ?? {};
      // 3. The audit row is written in the SAME transaction: if it fails, the configuration change rolls back.
      await appendAuditLog(ctx, {
        db: tx,
        actorUserId: userId,
        action: plan.audit.action,
        targetType: "availability",
        result: "SUCCESS",
        metadata: { ...plan.audit.metadata, conflictCount: conflicts.length, acknowledged: conflicts.length > 0 },
      });
      return { ok: true, message: ADMIN_SAFE_MESSAGES.saved, acknowledgedConflicts: conflicts.length, conflicts, ...persisted } satisfies AdminSuccess;
    });
  } catch (error) {
    if (error instanceof AdminError) {
      return { ok: false, code: error.code, message: error.failure.message ?? ADMIN_SAFE_MESSAGES.failed, ...error.failure };
    }
    logStructured("ERROR", { operation: "availability_admin_submit", errorType: "unexpected" });
    return { ok: false, code: "FAILED", message: ADMIN_SAFE_MESSAGES.failed };
  }
}

// ---------------------------------------------------------------- public operations

type Base = { principal: AuthorizationPrincipal | null; acknowledgementToken?: string | null; ipAddress?: string | null };

/** Generic entry used by the form layer: a full change object (validated by zod inside), same single write path. */
export function submitAvailabilityChange(ctx: IdentityContext, input: Base & { change: unknown }) {
  return submit(ctx, input.principal, input.change, input.acknowledgementToken, input.ipAddress);
}
export function saveWeeklyHours(ctx: IdentityContext, input: Base & { hours: unknown }) {
  return submit(ctx, input.principal, { type: "WEEKLY_HOURS", ...(input.hours as object) }, input.acknowledgementToken, input.ipAddress);
}
export function addAvailabilityException(ctx: IdentityContext, input: Base & { exception: unknown }) {
  return submit(ctx, input.principal, { type: "EXCEPTION_ADD", ...(input.exception as object) }, input.acknowledgementToken, input.ipAddress);
}
export function removeAvailabilityException(ctx: IdentityContext, input: Base & { exceptionId: unknown }) {
  return submit(ctx, input.principal, { type: "EXCEPTION_REMOVE", exceptionId: input.exceptionId }, input.acknowledgementToken, input.ipAddress);
}
export function saveBookingRules(ctx: IdentityContext, input: Base & { rules: unknown }) {
  return submit(ctx, input.principal, { type: "BOOKING_RULES", ...(input.rules as object) }, input.acknowledgementToken, input.ipAddress);
}
export function saveAppointmentType(ctx: IdentityContext, input: Base & { appointmentType: unknown }) {
  return submit(ctx, input.principal, { type: "APPOINTMENT_TYPE_SAVE", ...(input.appointmentType as object) }, input.acknowledgementToken, input.ipAddress);
}
export function setAppointmentTypeActive(ctx: IdentityContext, input: Base & { publicId: unknown; active: unknown }) {
  return submit(ctx, input.principal, { type: "APPOINTMENT_TYPE_ACTIVE", publicId: input.publicId, active: input.active }, input.acknowledgementToken, input.ipAddress);
}

/**
 * Informational only: computes the conflicts a change would cause, without writing and without taking the lock.
 * A save never trusts this result; it recomputes inside its own locked transaction (see `submit`).
 */
export async function previewAvailabilityImpact(
  ctx: IdentityContext,
  input: { principal: AuthorizationPrincipal | null; change: unknown; ipAddress?: string | null },
): Promise<AdminPreview | AdminFailure> {
  const auth = await authorize(ctx, input.principal);
  if (!auth.ok) return auth.failure;
  if (!(await withinLimit(ctx, auth.userId, input.ipAddress, "preview"))) {
    return { ok: false, code: "RATE_LIMITED", message: ADMIN_SAFE_MESSAGES.rateLimited };
  }
  const parsed = availabilityChangeSchema.safeParse(input.change);
  if (!parsed.success) {
    return { ok: false, code: "VALIDATION", message: ADMIN_SAFE_MESSAGES.invalid, issues: issuesOf(parsed.error) };
  }
  try {
    const now = ctx.now();
    const current = await loadConfig(ctx.db, auth.userId);
    const plan = planChange(auth.userId, current, parsed.data, now);
    const active = await loadActiveAppointments(ctx.db, auth.userId, now);
    const conflicts = conflictsFor(current, plan.next, parsed.data, active);
    return { ok: true, conflicts, acknowledgementToken: acknowledgementToken(auth.userId, parsed.data, conflicts, active) };
  } catch (error) {
    if (error instanceof AdminError) {
      return { ok: false, code: error.code, message: error.failure.message ?? ADMIN_SAFE_MESSAGES.failed };
    }
    return { ok: false, code: "FAILED", message: ADMIN_SAFE_MESSAGES.failed };
  }
}

export async function getAvailabilityConfig(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
): Promise<({ ok: true } & AvailabilityConfigView) | AdminFailure> {
  const auth = await authorize(ctx, principal);
  if (!auth.ok) return auth.failure;
  const now = ctx.now();
  const config = await loadConfig(ctx.db, auth.userId);
  const todayKey = formatLocalDate(now, PRACTICE_TIMEZONE);
  return {
    ok: true,
    today: todayKey,
    weeklyHours: [1, 2, 3, 4, 5, 6, 7].map((dayOfWeek) => {
      const row = config.hours.find((h) => h.dayOfWeek === dayOfWeek);
      return row
        ? { dayOfWeek, active: row.active, opensLocal: row.opensLocal, closesLocal: row.closesLocal, breaks: row.breaks, revision: revisionOf(row.updatedAt) }
        : { dayOfWeek, active: false, opensLocal: "09:00", closesLocal: "17:00", breaks: [], revision: "none" };
    }),
    exceptions: config.exceptions
      .filter((row) => (row.localDate ? row.localDate >= todayKey : (row.endsAt ?? now) > now))
      .sort((a, b) => (a.localDate ?? a.startsAt?.toISOString() ?? "").localeCompare(b.localDate ?? b.startsAt?.toISOString() ?? ""))
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        localDate: row.localDate,
        startsAt: row.startsAt?.toISOString() ?? null,
        endsAt: row.endsAt?.toISOString() ?? null,
        opensLocal: row.opensLocal,
        closesLocal: row.closesLocal,
        note: row.note,
      })),
    bookingRules: {
      slotGranularityMinutes: config.settings?.slotGranularityMinutes ?? null,
      minimumNoticeMinutes: config.settings?.minimumNoticeMinutes ?? null,
      maximumAdvanceDays: config.settings?.maximumAdvanceDays ?? null,
      cancellationMinimumNoticeMinutes: config.settings?.cancellationMinimumNoticeMinutes ?? null,
      revision: revisionOf(config.settings?.updatedAt),
    },
    appointmentTypes: config.types.map((row) => ({
      publicId: row.publicId,
      name: row.name,
      description: row.description,
      durationMinutes: row.durationMinutes,
      bufferBeforeMinutes: row.bufferBeforeMinutes,
      bufferAfterMinutes: row.bufferAfterMinutes,
      active: row.active,
      revision: revisionOf(row.updatedAt),
    })),
  };
}
