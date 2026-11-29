import { z } from "zod";

import { AVAILABILITY_EXCEPTION_KINDS, PUBLIC_APPOINTMENT_TYPE_ID_PATTERN } from "@/lib/appointments/constants";
import { parseLocalDate } from "@/lib/appointments/timezone";

/**
 * Zod validation for every availability write (M14 S2). One discriminated union, so a write that is
 * not described here cannot reach the database. All limits mirror (and are stricter than or equal to)
 * the migration 0008 CHECK constraints, so the database is a second line of defence, not the first.
 */
export const MAX_BREAKS_PER_DAY = 6;
export const MAX_FUTURE_EXCEPTIONS = 366;
export const MAX_ADVANCE_DAYS_LIMIT = 730;
export const MAX_UNAVAILABLE_PERIOD_DAYS = 366;

const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const LOCAL_DATE = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => parseLocalDate(value) !== null);
const INSTANT = z.string().refine((value) => !Number.isNaN(Date.parse(value)) && /^\d{4}-\d{2}-\d{2}T/.test(value));

export function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

const weeklyHours = z
  .object({
    type: z.literal("WEEKLY_HOURS"),
    expectedRevision: z.string().max(40).optional(),
    dayOfWeek: z.number().int().min(1).max(7),
    active: z.boolean(),
    opensLocal: TIME,
    closesLocal: TIME,
    breaks: z.array(z.object({ startsLocal: TIME, endsLocal: TIME }).strict()).max(MAX_BREAKS_PER_DAY),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (minutesOf(value.opensLocal) >= minutesOf(value.closesLocal)) {
      ctx.addIssue({ code: "custom", path: ["closesLocal"], message: "closes_before_opens" });
      return;
    }
    const sorted = [...value.breaks].sort((a, b) => minutesOf(a.startsLocal) - minutesOf(b.startsLocal));
    let previousEnd = minutesOf(value.opensLocal);
    sorted.forEach((row, index) => {
      const start = minutesOf(row.startsLocal);
      const end = minutesOf(row.endsLocal);
      if (start >= end) {
        ctx.addIssue({ code: "custom", path: ["breaks", index], message: "break_window_invalid" });
      } else if (start < previousEnd) {
        ctx.addIssue({ code: "custom", path: ["breaks", index], message: "break_overlaps_or_outside_hours" });
      } else if (end > minutesOf(value.closesLocal)) {
        ctx.addIssue({ code: "custom", path: ["breaks", index], message: "break_outside_hours" });
      }
      previousEnd = Math.max(previousEnd, end);
    });
  });

const exceptionAdd = z
  .object({
    type: z.literal("EXCEPTION_ADD"),
    kind: z.enum(AVAILABILITY_EXCEPTION_KINDS),
    localDate: LOCAL_DATE.nullable().optional(),
    startsAt: INSTANT.nullable().optional(),
    endsAt: INSTANT.nullable().optional(),
    opensLocal: TIME.nullable().optional(),
    closesLocal: TIME.nullable().optional(),
    note: z.string().trim().max(200).nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.kind === "FULL_DAY_CLOSURE") {
      if (!value.localDate) ctx.addIssue({ code: "custom", path: ["localDate"], message: "date_required" });
    } else if (value.kind === "CUSTOM_AVAILABILITY") {
      if (!value.localDate) ctx.addIssue({ code: "custom", path: ["localDate"], message: "date_required" });
      if (!value.opensLocal || !value.closesLocal || minutesOf(value.opensLocal) >= minutesOf(value.closesLocal)) {
        ctx.addIssue({ code: "custom", path: ["closesLocal"], message: "window_invalid" });
      }
    } else if (value.kind === "UNAVAILABLE_PERIOD") {
      const start = value.startsAt ? Date.parse(value.startsAt) : NaN;
      const end = value.endsAt ? Date.parse(value.endsAt) : NaN;
      if (Number.isNaN(start) || Number.isNaN(end) || start >= end) {
        ctx.addIssue({ code: "custom", path: ["endsAt"], message: "period_invalid" });
      } else if (end - start > MAX_UNAVAILABLE_PERIOD_DAYS * 86_400_000) {
        ctx.addIssue({ code: "custom", path: ["endsAt"], message: "period_too_long" });
      }
    }
  });

const exceptionRemove = z.object({ type: z.literal("EXCEPTION_REMOVE"), exceptionId: z.string().uuid() }).strict();

const bookingRules = z
  .object({
    type: z.literal("BOOKING_RULES"),
    expectedRevision: z.string().max(40).optional(),
    slotGranularityMinutes: z.number().int().min(5).max(120).nullable(),
    minimumNoticeMinutes: z.number().int().min(0).max(43_200).nullable(),
    maximumAdvanceDays: z.number().int().min(1).max(MAX_ADVANCE_DAYS_LIMIT).nullable(),
    cancellationMinimumNoticeMinutes: z.number().int().min(0).max(43_200).nullable(),
  })
  .strict();

const appointmentTypeSave = z
  .object({
    type: z.literal("APPOINTMENT_TYPE_SAVE"),
    expectedRevision: z.string().max(40).optional(),
    publicId: z.string().regex(PUBLIC_APPOINTMENT_TYPE_ID_PATTERN).optional(),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500),
    durationMinutes: z.number().int().min(5).max(480),
    bufferBeforeMinutes: z.number().int().min(0).max(240),
    bufferAfterMinutes: z.number().int().min(0).max(240),
    active: z.boolean().optional(),
  })
  .strict();

const appointmentTypeActive = z
  .object({
    type: z.literal("APPOINTMENT_TYPE_ACTIVE"),
    expectedRevision: z.string().max(40).optional(),
    publicId: z.string().regex(PUBLIC_APPOINTMENT_TYPE_ID_PATTERN),
    active: z.boolean(),
  })
  .strict();

export const availabilityChangeSchema = z.discriminatedUnion("type", [
  weeklyHours,
  exceptionAdd,
  exceptionRemove,
  bookingRules,
  appointmentTypeSave,
  appointmentTypeActive,
]);

export type AvailabilityChange = z.infer<typeof availabilityChangeSchema>;
export type WeeklyHoursChange = Extract<AvailabilityChange, { type: "WEEKLY_HOURS" }>;
export type ExceptionAddChange = Extract<AvailabilityChange, { type: "EXCEPTION_ADD" }>;
export type BookingRulesChange = Extract<AvailabilityChange, { type: "BOOKING_RULES" }>;
export type AppointmentTypeSaveChange = Extract<AvailabilityChange, { type: "APPOINTMENT_TYPE_SAVE" }>;
