import { and, asc, eq, gte, inArray } from "drizzle-orm";

import { availabilityService } from "@/lib/appointments/availability";
import { authorizeBookablePatient } from "@/lib/appointments/booking";
import { PRACTICE_TIMEZONE, PUBLIC_APPOINTMENT_TYPE_ID_PATTERN } from "@/lib/appointments/constants";
import {
  appointmentTypes,
  availabilityExceptions,
  practiceAppointmentSettings,
  practiceHours,
} from "@/lib/appointments/schema";
import { addLocalDays, formatLocalDate, parseLocalDate } from "@/lib/appointments/timezone";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";

/**
 * Patient-facing booking view (M14 S4): what the booking page may show, computed on the server.
 *
 * Nothing here is trusted by the booking itself: `requestAppointment` recomputes availability, the booking window and the
 * minimum notice under the calendar lock at submission time. This layer only explains and guides.
 *
 * Exposure rules: a patient only ever receives appointment-type name and length, the earliest and latest bookable dates, a
 * count of times and their start/end instants. Working hours, breaks, closures, other patients and appointments, and the
 * psychologist's identity are never returned. No Next.js imports, so every rule is unit-tested.
 */
export const BOOKING_TIMEZONE = PRACTICE_TIMEZONE;
export const BOOKING_TIMEZONE_LABEL = "India Standard Time (IST, Asia/Kolkata)";
export const DEFAULT_BOOKING_WINDOW_DAYS = 365;
export const NEXT_DAYS_LIMIT = 5;
export const NEXT_DAYS_SCAN = 60;

export const BOOKING_VIEW_MESSAGES = {
  notConfigured:
    "Online booking is not open yet. You can still send an enquiry through the contact form and the practice will get back to you.",
  invalidDate: "Please choose a valid date.",
  invalidType: "Please choose an appointment type.",
  closed: "No appointments are offered on that date. Please try another date.",
  fullyBooked: "All times on that date are taken. Please try another date.",
  noneSoon: "No times are available in the next two months. Please check back later or send an enquiry.",
} as const;

export type BookableTypeView = {
  publicId: string;
  name: string;
  durationMinutes: number;
  minDate: string;
  maxDate: string;
};

export type BookingViewResult =
  | { ok: true; state: "READY"; timezone: typeof BOOKING_TIMEZONE; timezoneLabel: string; todayLocal: string; types: BookableTypeView[] }
  | { ok: true; state: "NOT_CONFIGURED"; message: string }
  | { ok: false; code: string; message: string };

export type EmptyReason = "TOO_SOON" | "TOO_FAR" | "CLOSED" | "FULLY_BOOKED";

export type BookableSlotsResult =
  | { ok: true; date: string; timezone: typeof BOOKING_TIMEZONE; timezoneLabel: string; slots: { start: string; end: string }[]; emptyReason?: EmptyReason; message?: string }
  | { ok: false; code: string; message: string };

export type NextDaysResult =
  | { ok: true; days: { date: string; slotCount: number; firstStart: string }[]; message?: string }
  | { ok: false; code: string; message: string };

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function dateKey(civil: { year: number; month: number; day: number }): string {
  return `${pad(civil.year, 4)}-${pad(civil.month)}-${pad(civil.day)}`;
}

export function humanizeMinutes(minutes: number): string {
  if (minutes >= 1440 && minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days} day${days === 1 ? "" : "s"}`;
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

type TypeWindow = BookableTypeView & { minimumNoticeMinutes: number; maximumAdvanceDays: number | null };

async function loadBookableTypes(ctx: IdentityContext): Promise<TypeWindow[]> {
  const rows = await ctx.db
    .select({
      publicId: appointmentTypes.publicId,
      name: appointmentTypes.name,
      durationMinutes: appointmentTypes.durationMinutes,
      psychologistUserId: appointmentTypes.psychologistUserId,
    })
    .from(appointmentTypes)
    .where(eq(appointmentTypes.active, true))
    .orderBy(asc(appointmentTypes.name), asc(appointmentTypes.publicId));
  if (rows.length === 0) return [];

  const owners = [...new Set(rows.map((row) => row.psychologistUserId))];
  const now = ctx.now();
  const todayKey = formatLocalDate(now, PRACTICE_TIMEZONE);
  const today = parseLocalDate(todayKey);
  if (!today) return [];

  const settings = await ctx.db
    .select()
    .from(practiceAppointmentSettings)
    .where(inArray(practiceAppointmentSettings.psychologistUserId, owners));
  const activeHours = await ctx.db
    .select({ owner: practiceHours.psychologistUserId })
    .from(practiceHours)
    .where(and(inArray(practiceHours.psychologistUserId, owners), eq(practiceHours.active, true)));
  const customDays = await ctx.db
    .select({ owner: availabilityExceptions.psychologistUserId })
    .from(availabilityExceptions)
    .where(
      and(
        inArray(availabilityExceptions.psychologistUserId, owners),
        eq(availabilityExceptions.kind, "CUSTOM_AVAILABILITY"),
        gte(availabilityExceptions.localDate, todayKey),
      ),
    );

  const result: TypeWindow[] = [];
  for (const row of rows) {
    const setting = settings.find((s) => s.psychologistUserId === row.psychologistUserId);
    const hasHours =
      activeHours.some((h) => h.owner === row.psychologistUserId) || customDays.some((d) => d.owner === row.psychologistUserId);
    if (!setting || !setting.slotGranularityMinutes || setting.slotGranularityMinutes <= 0 || !hasHours) continue;
    const noticeMinutes = setting.minimumNoticeMinutes ?? 0;
    const earliest = new Date(now.getTime() + noticeMinutes * 60_000);
    const minDate = formatLocalDate(earliest, PRACTICE_TIMEZONE);
    const maxDate = dateKey(addLocalDays(today, setting.maximumAdvanceDays ?? DEFAULT_BOOKING_WINDOW_DAYS));
    result.push({
      publicId: row.publicId,
      name: row.name,
      durationMinutes: row.durationMinutes,
      minDate: minDate > todayKey ? minDate : todayKey,
      maxDate,
      minimumNoticeMinutes: noticeMinutes,
      maximumAdvanceDays: setting.maximumAdvanceDays,
    });
  }
  return result;
}

export async function getBookingView(ctx: IdentityContext, principal: AuthorizationPrincipal | null): Promise<BookingViewResult> {
  const authorized = await authorizeBookablePatient(ctx, principal);
  if (!authorized.ok) return { ok: false, code: authorized.code, message: authorized.message };
  const types = await loadBookableTypes(ctx);
  if (types.length === 0) return { ok: true, state: "NOT_CONFIGURED", message: BOOKING_VIEW_MESSAGES.notConfigured };
  return {
    ok: true,
    state: "READY",
    timezone: BOOKING_TIMEZONE,
    timezoneLabel: BOOKING_TIMEZONE_LABEL,
    todayLocal: formatLocalDate(ctx.now(), PRACTICE_TIMEZONE),
    types: types.map(({ publicId, name, durationMinutes, minDate, maxDate }) => ({ publicId, name, durationMinutes, minDate, maxDate })),
  };
}

async function resolveType(ctx: IdentityContext, typePublicId: string): Promise<TypeWindow | null> {
  if (!PUBLIC_APPOINTMENT_TYPE_ID_PATTERN.test(typePublicId)) return null;
  return (await loadBookableTypes(ctx)).find((row) => row.publicId === typePublicId) ?? null;
}

export async function getBookableSlots(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: { appointmentTypePublicId: string; dateLocal: string },
): Promise<BookableSlotsResult> {
  const authorized = await authorizeBookablePatient(ctx, principal);
  if (!authorized.ok) return { ok: false, code: authorized.code, message: authorized.message };
  if (!parseLocalDate(input.dateLocal)) return { ok: false, code: "VALIDATION", message: BOOKING_VIEW_MESSAGES.invalidDate };
  const type = await resolveType(ctx, input.appointmentTypePublicId);
  if (!type) return { ok: false, code: "TYPE_UNAVAILABLE", message: BOOKING_VIEW_MESSAGES.invalidType };
  const base = { ok: true as const, date: input.dateLocal, timezone: BOOKING_TIMEZONE, timezoneLabel: BOOKING_TIMEZONE_LABEL, slots: [] };

  if (input.dateLocal < type.minDate) {
    return {
      ...base,
      emptyReason: "TOO_SOON",
      message:
        type.minimumNoticeMinutes > 0
          ? `Appointments need at least ${humanizeMinutes(type.minimumNoticeMinutes)} notice. The earliest date you can choose is ${type.minDate}.`
          : `That date has passed. The earliest date you can choose is ${type.minDate}.`,
    };
  }
  if (input.dateLocal > type.maxDate) {
    return {
      ...base,
      emptyReason: "TOO_FAR",
      message: `Appointments can be requested up to ${type.maximumAdvanceDays ?? DEFAULT_BOOKING_WINDOW_DAYS} days ahead. The latest date you can choose is ${type.maxDate}.`,
    };
  }
  const result = await availabilityService.getAvailableSlots(ctx, { appointmentTypePublicId: type.publicId, dateLocal: input.dateLocal });
  if (!result.ok) return { ok: false, code: result.code, message: result.message };
  if (result.slots.length > 0) return { ...base, slots: result.slots };
  const practice = await availabilityService.getPracticeAvailability(ctx, { appointmentTypePublicId: type.publicId, dateLocal: input.dateLocal });
  const closed = practice.ok && practice.windows.length === 0;
  return closed
    ? { ...base, emptyReason: "CLOSED", message: BOOKING_VIEW_MESSAGES.closed }
    : { ...base, emptyReason: "FULLY_BOOKED", message: BOOKING_VIEW_MESSAGES.fullyBooked };
}

/** First few dates (computed on the server, inside the booking window) that still have at least one bookable time. */
export async function getNextAvailableDays(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: { appointmentTypePublicId: string; limit?: number; scanDays?: number },
): Promise<NextDaysResult> {
  const authorized = await authorizeBookablePatient(ctx, principal);
  if (!authorized.ok) return { ok: false, code: authorized.code, message: authorized.message };
  const type = await resolveType(ctx, input.appointmentTypePublicId);
  if (!type) return { ok: false, code: "TYPE_UNAVAILABLE", message: BOOKING_VIEW_MESSAGES.invalidType };
  const limit = Math.min(Math.max(1, Math.floor(input.limit ?? NEXT_DAYS_LIMIT)), 10);
  const scan = Math.min(Math.max(1, Math.floor(input.scanDays ?? NEXT_DAYS_SCAN)), NEXT_DAYS_SCAN);
  const start = parseLocalDate(type.minDate);
  if (!start) return { ok: true, days: [], message: BOOKING_VIEW_MESSAGES.noneSoon };
  const days: { date: string; slotCount: number; firstStart: string }[] = [];
  for (let offset = 0; offset < scan && days.length < limit; offset += 1) {
    const date = dateKey(addLocalDays(start, offset));
    if (date > type.maxDate) break;
    const result = await availabilityService.getAvailableSlots(ctx, { appointmentTypePublicId: type.publicId, dateLocal: date });
    if (result.ok && result.slots.length > 0) {
      days.push({ date, slotCount: result.slots.length, firstStart: result.slots[0].start });
    }
  }
  return days.length > 0 ? { ok: true, days } : { ok: true, days, message: BOOKING_VIEW_MESSAGES.noneSoon };
}
