import Link from "next/link";

import { loadPracticeCalendarPage } from "@/app/psychologist/practice/appointments/actions";
import { PracticeNav } from "@/components/practice/PracticeNav";
import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { APPOINTMENT_STATUS_LABELS } from "@/lib/appointments/constants";
import { CALENDAR_VIEWS, type CalendarDay, type CalendarItem } from "@/lib/appointments/practice-calendar";

export const dynamic = "force-dynamic";

const BASE = "/psychologist/practice/appointments/calendar";
const timeFormat = (iso: string, timezone: string) =>
  new Intl.DateTimeFormat("en-IN", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
const pillClass = (active: boolean) =>
  active ? "bg-brand text-background rounded-full px-3 py-1.5 text-sm" : "border-brand-muted/40 text-text rounded-full border px-3 py-1.5 text-sm";
const dayNumber = (date: string) => String(Number(date.slice(8, 10)));
const MUTED = new Set(["CANCELLED", "REJECTED"]);

function Entry({ item, compact = false }: { item: CalendarItem; compact?: boolean }) {
  const muted = MUTED.has(item.status);
  return (
    <Link
      href={`/psychologist/practice/appointments/${item.publicId}`}
      className={`border-brand-muted/30 block rounded-[var(--radius-md)] border px-3 py-2 text-sm ${muted ? "text-text-muted line-through" : ""}`}
    >
      <span className="font-medium">
        {timeFormat(item.start, item.timezone)}
        {compact ? "" : `–${timeFormat(item.end, item.timezone)}`}
      </span>{" "}
      <span>{item.patient.displayName}</span>
      <span className="text-text-muted block text-xs">
        {item.appointmentTypeName} · {APPOINTMENT_STATUS_LABELS[item.status]}
      </span>
    </Link>
  );
}

function DayColumn({ day }: { day: CalendarDay }) {
  return (
    <section aria-label={day.date} className={`rounded-[var(--radius-md)] ${day.isToday ? "ring-brand ring-1" : ""}`}>
      <h3 className="text-sm font-medium">
        <Link href={`${BASE}?view=day&date=${day.date}`} className="underline underline-offset-4">
          {day.weekday} {dayNumber(day.date)}
        </Link>
        {day.isToday ? <span className="text-text-muted ml-2 text-xs">today</span> : null}
      </h3>
      <ul className="mt-2 space-y-2">
        {day.items.length === 0 ? <li className="text-text-muted text-xs">No appointments</li> : day.items.map((item) => <li key={item.publicId}><Entry item={item} compact /></li>)}
      </ul>
    </section>
  );
}

export default async function PracticeCalendarPage({ searchParams }: { searchParams: Promise<{ view?: string; date?: string }> }) {
  const params = await searchParams;
  const result = await loadPracticeCalendarPage({ view: params.view, date: params.date });
  if (!result.ok) {
    return (
      <Section className="pt-12 md:pt-16">
        <Container>
          <PracticeNav current="/psychologist/practice/appointments" />
          <h1>Calendar</h1>
          <p role="alert" className="mt-6">
            {result.message}
          </p>
        </Container>
      </Section>
    );
  }
  const link = (view: string, date: string) => `${BASE}?view=${view}&date=${date}`;
  const empty = result.total === 0;
  return (
    <Section className="pt-12 md:pt-16">
      <Container>
        <PracticeNav current="/psychologist/practice/appointments" />
        <h1>Calendar</h1>
        <nav aria-label="Appointment views" className="mt-4 flex flex-wrap items-center gap-2">
          <Link href="/psychologist/practice/appointments" className={pillClass(false)}>
            List
          </Link>
          {CALENDAR_VIEWS.map((view) => (
            <Link key={view} href={link(view, result.anchor)} aria-current={result.view === view ? "page" : undefined} className={pillClass(result.view === view)}>
              {view[0].toUpperCase() + view.slice(1)}
            </Link>
          ))}
        </nav>
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl" aria-live="polite">
            {result.title}
          </h2>
          <div className="flex items-center gap-2" role="group" aria-label="Move">
            <Link href={link(result.view, result.prev)} className={pillClass(false)} rel="prev">
              ← Previous
            </Link>
            <Link href={link(result.view, result.today)} className={pillClass(false)}>
              Today
            </Link>
            <Link href={link(result.view, result.next)} className={pillClass(false)} rel="next">
              Next →
            </Link>
          </div>
        </div>
        {result.truncated ? (
          <p role="status" className="text-text-muted mt-3 text-sm">
            Showing the first {result.total} appointments of this range. Use the day or week view for the full picture.
          </p>
        ) : null}
        {empty ? (
          <p role="status" className="mt-8 text-sm">
            No appointments in this {result.view}.
          </p>
        ) : null}

        {result.view === "day" ? (
          <ul className="mt-6 space-y-2">
            {result.days[0].items.map((item) => (
              <li key={item.publicId}>
                <Entry item={item} />
              </li>
            ))}
          </ul>
        ) : result.view === "week" ? (
          <div className="mt-6 grid gap-4 md:grid-cols-7">
            {result.days.map((day) => (
              <DayColumn key={day.date} day={day} />
            ))}
          </div>
        ) : (
          <>
            <div className="mt-6 hidden grid-cols-7 gap-1 text-center text-xs font-medium sm:grid" aria-hidden="true">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((name) => (
                <div key={name}>{name}</div>
              ))}
            </div>
            <ol className="mt-2 grid grid-cols-7 gap-1" aria-label="Days of the month">
              {result.days.map((day) => (
                <li
                  key={day.date}
                  className={`border-brand-muted/25 min-h-[3.5rem] rounded border p-1 sm:min-h-[6rem] ${day.inRange ? "" : "opacity-40"} ${day.isToday ? "ring-brand ring-1" : ""}`}
                >
                  <Link href={link("day", day.date)} className="block text-xs underline underline-offset-2" aria-label={`${day.date}, ${day.items.length} appointment${day.items.length === 1 ? "" : "s"}`}>
                    {dayNumber(day.date)}
                  </Link>
                  {day.items.length > 0 ? (
                    <>
                      <span className="bg-accent mt-1 inline-block rounded-full px-1.5 text-xs sm:hidden">{day.items.length}</span>
                      <ul className="mt-1 hidden space-y-0.5 sm:block">
                        {day.items.slice(0, 3).map((item) => (
                          <li key={item.publicId} className={`truncate text-xs ${MUTED.has(item.status) ? "text-text-muted line-through" : ""}`}>
                            <Link href={`/psychologist/practice/appointments/${item.publicId}`} className="hover:underline">
                              {timeFormat(item.start, item.timezone)} {item.patient.displayName}
                            </Link>
                          </li>
                        ))}
                        {day.items.length > 3 ? (
                          <li className="text-text-muted text-xs">
                            <Link href={link("day", day.date)} className="underline">
                              +{day.items.length - 3} more
                            </Link>
                          </li>
                        ) : null}
                      </ul>
                    </>
                  ) : null}
                </li>
              ))}
            </ol>
          </>
        )}
      </Container>
    </Section>
  );
}
