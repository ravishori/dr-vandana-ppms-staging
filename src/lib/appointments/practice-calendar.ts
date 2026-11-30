import { and, asc, eq, gte, lt } from "drizzle-orm";

import { PRACTICE_TIMEZONE, type AppointmentStatus } from "@/lib/appointments/constants";
import type { LifecycleFailure } from "@/lib/appointments/lifecycle";
import { authorizePracticePsychologist } from "@/lib/appointments/lifecycle";
import { appointmentTypes, appointments } from "@/lib/appointments/schema";
import {
  addLocalDays,
  formatLocalDate,
  parseLocalDate,
  startOfLocalDay,
} from "@/lib/appointments/timezone";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";
import { patientProfiles, users } from "@/lib/identity/schema";

/**
 * Day, week and month calendar of the signed-in psychologist's own appointments (read only; changes go through the existing
 * lifecycle service). Dates are civil dates in the practice time zone; weeks start on Monday.
 */
export const CALENDAR_VIEWS = ["day", "week", "month"] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];
export const CALENDAR_ROW_LIMIT = 600;

type Civil = { year: number; month: number; day: number };

export type CalendarItem = {
  publicId: string;
  status: AppointmentStatus;
  start: string;
  end: string;
  timezone: string;
  appointmentTypeName: string;
  patient: { publicId: string; displayName: string };
};

export type CalendarDay = { date: string; weekday: string; inRange: boolean; isToday: boolean; items: CalendarItem[] };

export type PracticeCalendar = {
  ok: true;
  view: CalendarView;
  anchor: string;
  today: string;
  title: string;
  from: string;
  to: string;
  prev: string;
  next: string;
  days: CalendarDay[];
  total: number;
  truncated: boolean;
};

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const fmt = (c: Civil) => `${String(c.year).padStart(4, "0")}-${String(c.month).padStart(2, "0")}-${String(c.day).padStart(2, "0")}`;
/** 0 = Monday ... 6 = Sunday for a civil date. */
const weekdayIndex = (c: Civil) => (new Date(Date.UTC(c.year, c.month - 1, c.day)).getUTCDay() + 6) % 7;
const startOfWeek = (c: Civil) => addLocalDays(c, -weekdayIndex(c));
const addMonths = (c: Civil, months: number): Civil => {
  const total = c.year * 12 + (c.month - 1) + months;
  return { year: Math.floor(total / 12), month: (total % 12) + 1, day: 1 };
};
const daysInMonth = (c: Civil) => new Date(Date.UTC(c.year, c.month, 0)).getUTCDate();

export function normaliseCalendarView(value: string | undefined | null): CalendarView {
  return (CALENDAR_VIEWS as readonly string[]).includes(value ?? "") ? (value as CalendarView) : "week";
}

export async function listPracticeCalendar(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  input: { view?: string; date?: string },
): Promise<PracticeCalendar | LifecycleFailure> {
  const authorized = await authorizePracticePsychologist(ctx, principal);
  if (!authorized.ok) return authorized;
  const view = normaliseCalendarView(input.view);
  const todayText = formatLocalDate(ctx.now(), PRACTICE_TIMEZONE);
  const anchorCivil = (input.date ? parseLocalDate(input.date) : null) ?? (parseLocalDate(todayText) as Civil);
  // keep dates inside a sane window so a hostile query string cannot ask for the year 0 or 9999
  const anchor: Civil = anchorCivil.year < 2000 || anchorCivil.year > 2100 ? (parseLocalDate(todayText) as Civil) : anchorCivil;

  let from: Civil;
  let to: Civil; // inclusive
  let prev: Civil;
  let next: Civil;
  let title: string;
  if (view === "day") {
    from = anchor;
    to = anchor;
    prev = addLocalDays(anchor, -1);
    next = addLocalDays(anchor, 1);
    title = `${WEEKDAYS[weekdayIndex(anchor)]}, ${anchor.day} ${MONTHS[anchor.month - 1]} ${anchor.year}`;
  } else if (view === "week") {
    from = startOfWeek(anchor);
    to = addLocalDays(from, 6);
    prev = addLocalDays(anchor, -7);
    next = addLocalDays(anchor, 7);
    title = `${from.day} ${MONTHS[from.month - 1].slice(0, 3)} – ${to.day} ${MONTHS[to.month - 1].slice(0, 3)} ${to.year}`;
  } else {
    const first: Civil = { year: anchor.year, month: anchor.month, day: 1 };
    const last: Civil = { year: anchor.year, month: anchor.month, day: daysInMonth(first) };
    from = startOfWeek(first);
    to = addLocalDays(startOfWeek(last), 6);
    prev = addMonths(first, -1);
    next = addMonths(first, 1);
    title = `${MONTHS[anchor.month - 1]} ${anchor.year}`;
  }

  const rangeStart = startOfLocalDay(from, PRACTICE_TIMEZONE);
  const rangeEnd = startOfLocalDay(addLocalDays(to, 1), PRACTICE_TIMEZONE);
  const rows = await ctx.db
    .select({
      publicId: appointments.publicId,
      status: appointments.status,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      timezone: appointments.timezone,
      typeName: appointmentTypes.name,
      patientPublicId: users.publicId,
      patientName: patientProfiles.displayName,
    })
    .from(appointments)
    .innerJoin(appointmentTypes, eq(appointments.appointmentTypeId, appointmentTypes.id))
    .innerJoin(users, eq(appointments.patientUserId, users.id))
    .innerJoin(patientProfiles, eq(patientProfiles.userId, users.id))
    .where(and(eq(appointments.psychologistUserId, authorized.principal.userId), gte(appointments.startsAt, rangeStart), lt(appointments.startsAt, rangeEnd)))
    .orderBy(asc(appointments.startsAt), asc(appointments.id))
    .limit(CALENDAR_ROW_LIMIT + 1);

  const truncated = rows.length > CALENDAR_ROW_LIMIT;
  const byDate = new Map<string, CalendarItem[]>();
  for (const row of rows.slice(0, CALENDAR_ROW_LIMIT)) {
    const key = formatLocalDate(row.startsAt, PRACTICE_TIMEZONE);
    const list = byDate.get(key) ?? [];
    list.push({
      publicId: row.publicId,
      status: row.status as AppointmentStatus,
      start: row.startsAt.toISOString(),
      end: row.endsAt.toISOString(),
      timezone: row.timezone,
      appointmentTypeName: row.typeName,
      patient: { publicId: row.patientPublicId, displayName: row.patientName },
    });
    byDate.set(key, list);
  }

  const days: CalendarDay[] = [];
  for (let cursor = from; fmt(cursor) <= fmt(to); cursor = addLocalDays(cursor, 1)) {
    const key = fmt(cursor);
    days.push({
      date: key,
      weekday: WEEKDAYS[weekdayIndex(cursor)],
      inRange: view !== "month" || (cursor.year === anchor.year && cursor.month === anchor.month),
      isToday: key === todayText,
      items: byDate.get(key) ?? [],
    });
  }
  return {
    ok: true,
    view,
    anchor: fmt(anchor),
    today: todayText,
    title,
    from: fmt(from),
    to: fmt(to),
    prev: fmt(prev),
    next: fmt(next),
    days,
    total: Math.min(rows.length, CALENDAR_ROW_LIMIT),
    truncated,
  };
}
