import {
  previewAvailabilityImpact,
  submitAvailabilityChange,
  type ConflictKind,
  type ConflictView,
} from "@/lib/appointments/availability-admin";
import { PRACTICE_TIMEZONE } from "@/lib/appointments/constants";
import { parseLocalDate, parseLocalTime, zonedCivilToUtc } from "@/lib/appointments/timezone";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";

/**
 * Form layer for the availability page (M14 S3). Turns browser FormData into an availability change and calls the S2 service.
 *
 *  - Only the fields named below are read; every other field (including any "psychologistUserId") is ignored, so the acting
 *    psychologist can only ever be the authenticated principal.
 *  - The service re-authorizes, rate-limits, validates with zod, locks, revalidates conflicts and audits (S2). Nothing here
 *    weakens or bypasses that.
 *  - Messages shown to the browser are fixed strings from the service or this file; raw input is never echoed back.
 *  - No Next.js imports, so the whole layer is unit-testable.
 */
export type AvailabilityFormKind =
  | "hours"
  | "exceptionAdd"
  | "exceptionRemove"
  | "rules"
  | "typeSave"
  | "typeActive";

export type FormActionState = {
  status: "idle" | "ok" | "error" | "conflict" | "preview";
  message: string;
  conflicts?: ConflictView[];
  token?: string;
  fields?: string[];
};

export const CONFLICT_LABELS: Record<ConflictKind, string> = {
  OUTSIDE_WORKING_WINDOWS: "Its time falls outside the new working times",
  PROPOSED_TIME_OUTSIDE_WORKING_WINDOWS: "Its pending reschedule time falls outside the new working times",
  STORED_LENGTH_DIFFERS: "Its booked length differs from the new duration",
  STORED_BUFFER_DIFFERS: "Its booked buffers differ from the new buffers",
  TYPE_DEACTIVATED: "Its type is being deactivated (it cannot be rescheduled online)",
};

const FIELD_LABELS: Record<string, string> = {
  dayOfWeek: "Day",
  opensLocal: "Opening time",
  closesLocal: "Closing time",
  breaks: "Breaks",
  kind: "Kind",
  localDate: "Date",
  startsAt: "Start",
  endsAt: "End",
  note: "Note",
  slotGranularityMinutes: "Slot step",
  minimumNoticeMinutes: "Minimum notice",
  maximumAdvanceDays: "Booking window",
  cancellationMinimumNoticeMinutes: "Cancellation notice",
  name: "Name",
  description: "Description",
  durationMinutes: "Duration",
  bufferBeforeMinutes: "Buffer before",
  bufferAfterMinutes: "Buffer after",
  exceptionId: "Entry",
  publicId: "Appointment type",
  expectedRevision: "Page version",
  active: "Active",
  type: "Request",
};

const INVALID: FormActionState = { status: "error", message: "Some values are not valid. Please check them and try again." };

function text(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function whole(form: FormData, key: string): number | null {
  const raw = text(form, key);
  if (raw === "") return null;
  return /^-?\d+$/.test(raw) ? Number(raw) : Number.NaN;
}

function istInstant(date: string, time: string): string | null {
  const day = parseLocalDate(date);
  const clock = parseLocalTime(time);
  if (!day || !clock) return null;
  return zonedCivilToUtc({ ...day, hour: clock.hour, minute: clock.minute, second: 0 }, PRACTICE_TIMEZONE).toISOString();
}

type Built = { change: Record<string, unknown> } | { error: FormActionState };

/** Pure: builds the change object the service validates. Returns an error state when a required control field is missing. */
export function buildAvailabilityChange(kind: AvailabilityFormKind, form: FormData): Built {
  const revision = text(form, "expectedRevision");
  switch (kind) {
    case "hours": {
      if (!revision) return { error: INVALID };
      const breaks: { startsLocal: string; endsLocal: string }[] = [];
      for (let i = 0; i < 6; i += 1) {
        const startsLocal = text(form, `breakStart${i}`);
        const endsLocal = text(form, `breakEnd${i}`);
        if (startsLocal || endsLocal) breaks.push({ startsLocal, endsLocal });
      }
      return {
        change: {
          type: "WEEKLY_HOURS",
          dayOfWeek: whole(form, "dayOfWeek"),
          active: form.get("active") === "on",
          opensLocal: text(form, "opensLocal"),
          closesLocal: text(form, "closesLocal"),
          breaks,
          expectedRevision: revision,
        },
      };
    }
    case "exceptionAdd": {
      const exceptionKind = text(form, "kind");
      const note = text(form, "note");
      const base = { type: "EXCEPTION_ADD", kind: exceptionKind, note: note === "" ? null : note };
      if (exceptionKind === "FULL_DAY_CLOSURE") return { change: { ...base, localDate: text(form, "localDate") } };
      if (exceptionKind === "CUSTOM_AVAILABILITY") {
        return { change: { ...base, localDate: text(form, "localDate"), opensLocal: text(form, "opensLocal"), closesLocal: text(form, "closesLocal") } };
      }
      if (exceptionKind === "UNAVAILABLE_PERIOD") {
        const startsAt = istInstant(text(form, "startDate"), text(form, "startTime"));
        const endsAt = istInstant(text(form, "endDate"), text(form, "endTime"));
        if (!startsAt || !endsAt) return { error: INVALID };
        return { change: { ...base, startsAt, endsAt } };
      }
      return { error: INVALID };
    }
    case "exceptionRemove":
      return { change: { type: "EXCEPTION_REMOVE", exceptionId: text(form, "exceptionId") } };
    case "rules":
      if (!revision) return { error: INVALID };
      return {
        change: {
          type: "BOOKING_RULES",
          slotGranularityMinutes: whole(form, "slotGranularityMinutes"),
          minimumNoticeMinutes: whole(form, "minimumNoticeMinutes"),
          maximumAdvanceDays: whole(form, "maximumAdvanceDays"),
          cancellationMinimumNoticeMinutes: whole(form, "cancellationMinimumNoticeMinutes"),
          expectedRevision: revision,
        },
      };
    case "typeSave": {
      const publicId = text(form, "publicId");
      if (publicId && !revision) return { error: INVALID };
      return {
        change: {
          type: "APPOINTMENT_TYPE_SAVE",
          ...(publicId ? { publicId, expectedRevision: revision } : {}),
          name: text(form, "name"),
          description: text(form, "description"),
          durationMinutes: whole(form, "durationMinutes"),
          bufferBeforeMinutes: whole(form, "bufferBeforeMinutes"),
          bufferAfterMinutes: whole(form, "bufferAfterMinutes"),
        },
      };
    }
    case "typeActive":
      if (!revision) return { error: INVALID };
      return { change: { type: "APPOINTMENT_TYPE_ACTIVE", publicId: text(form, "publicId"), active: text(form, "active") === "true", expectedRevision: revision } };
  }
}

export async function runAvailabilityForm(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  kind: AvailabilityFormKind,
  form: FormData,
  ipAddress?: string | null,
): Promise<FormActionState> {
  const built = buildAvailabilityChange(kind, form);
  if ("error" in built) return built.error;
  const token = text(form, "acknowledgementToken") || null;

  if (text(form, "intent") === "preview") {
    const preview = await previewAvailabilityImpact(ctx, { principal, change: built.change, ipAddress });
    if (!preview.ok) return failure(preview);
    return {
      status: "preview",
      message: preview.conflicts.length === 0 ? "No existing appointment is affected." : "These existing appointments would be affected. Nothing has been changed.",
      conflicts: preview.conflicts,
      token: preview.acknowledgementToken,
    };
  }

  const result = await submitAvailabilityChange(ctx, { principal, change: built.change, acknowledgementToken: token, ipAddress });
  if (result.ok) {
    return {
      status: "ok",
      message: result.acknowledgedConflicts > 0 ? "Saved. The affected appointments were not changed." : result.message,
    };
  }
  return failure(result);
}

function failure(result: {
  code: string;
  message: string;
  issues?: { path: string }[];
  conflicts?: ConflictView[];
  acknowledgementToken?: string;
}): FormActionState {
  if (result.code === "CONFLICT_ACK_REQUIRED") {
    return { status: "conflict", message: result.message, conflicts: result.conflicts ?? [], token: result.acknowledgementToken };
  }
  const fields = [...new Set((result.issues ?? []).map((issue) => FIELD_LABELS[issue.path.split(".")[0]] ?? "Value"))];
  return { status: "error", message: result.message, ...(fields.length > 0 ? { fields } : {}) };
}
