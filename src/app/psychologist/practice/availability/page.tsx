import { PracticeNav } from "@/components/practice/PracticeNav";
import {
  ExceptionAddForm,
  ExceptionRemoveForm,
  RulesForm,
  TypeActiveForm,
  TypeForm,
  WeeklyHoursForm,
} from "@/components/practice/availability/AvailabilityForms";
import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { getAvailabilityConfig } from "@/lib/appointments/availability-admin";
import { formatLocalDate } from "@/lib/appointments/timezone";
import { requireAuthorizedPracticeSession } from "@/lib/practice/session";

export const dynamic = "force-dynamic";

const KIND_LABELS: Record<string, string> = {
  FULL_DAY_CLOSURE: "Closed all day",
  CUSTOM_AVAILABILITY: "Different hours",
  UNAVAILABLE_PERIOD: "Time off",
};

const instant = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short", hour12: false });

export default async function PracticeAvailabilityPage() {
  const session = await requireAuthorizedPracticeSession();
  const config = await getAvailabilityConfig(session.ctx, session.principal);
  if (!config.ok) {
    return (
      <Section className="pt-12 md:pt-16">
        <Container>
          <PracticeNav current="/psychologist/practice/availability" />
          <h1>Availability</h1>
          <p className="mt-6">{config.message}</p>
        </Container>
      </Section>
    );
  }
  const maxDate = formatLocalDate(new Date(session.ctx.now().getTime() + 730 * 86_400_000));
  return (
    <Section className="pt-12 md:pt-16">
      <Container>
        <PracticeNav current="/psychologist/practice/availability" />
        <h1>Availability</h1>
        <p className="text-text-muted mt-3 max-w-2xl text-sm leading-relaxed">
          Set when patients can book. All times are India Standard Time. Changes apply to new bookings only; existing appointments are never changed or cancelled
          automatically. If a change affects existing appointments you will be shown them and asked to confirm.
        </p>

        <h2 className="mt-10 text-xl">Weekly working hours</h2>
        <div className="mt-4 grid gap-6 lg:grid-cols-2">
          {config.weeklyHours.map((day) => (
            <div key={day.dayOfWeek} className="border-brand-muted/30 rounded-2xl border p-4 sm:p-5">
              <WeeklyHoursForm day={day} />
            </div>
          ))}
        </div>

        <h2 className="mt-12 text-xl">Dates off and special hours</h2>
        {config.exceptions.length === 0 ? (
          <p className="text-text-muted mt-3 text-sm">No upcoming dates off or special hours.</p>
        ) : (
          <ul className="mt-4 divide-y" aria-label="Upcoming dates off and special hours">
            {config.exceptions.map((row) => {
              const summary =
                row.kind === "UNAVAILABLE_PERIOD"
                  ? `${instant.format(new Date(row.startsAt as string))} to ${instant.format(new Date(row.endsAt as string))}`
                  : row.kind === "CUSTOM_AVAILABILITY"
                    ? `${row.localDate} ${row.opensLocal}–${row.closesLocal}`
                    : `${row.localDate}`;
              return (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <span>
                    <span className="font-medium">{KIND_LABELS[row.kind] ?? row.kind}</span> · {summary}
                    {row.note ? <span className="text-text-muted"> · {row.note}</span> : null}
                  </span>
                  <ExceptionRemoveForm id={row.id} summary={`${KIND_LABELS[row.kind] ?? row.kind} ${summary}`} />
                </li>
              );
            })}
          </ul>
        )}
        <div className="border-brand-muted/30 mt-6 rounded-2xl border p-4 sm:p-5">
          <ExceptionAddForm minDate={config.today} maxDate={maxDate} />
        </div>

        <h2 className="mt-12 text-xl">Booking rules</h2>
        <div className="border-brand-muted/30 mt-4 rounded-2xl border p-4 sm:p-5">
          <RulesForm rules={config.bookingRules} />
        </div>

        <h2 className="mt-12 text-xl">Appointment types</h2>
        <p className="text-text-muted mt-2 max-w-2xl text-sm">
          Changing a length or buffer applies to new bookings. Appointments already booked keep their stored times.
        </p>
        <div className="mt-4 space-y-6">
          {config.appointmentTypes.map((type) => (
            <div key={type.publicId} className="border-brand-muted/30 rounded-2xl border p-4 sm:p-5">
              <TypeForm type={type} />
              <div className="mt-3">
                <TypeActiveForm publicId={type.publicId} active={type.active} revision={type.revision} name={type.name} />
              </div>
            </div>
          ))}
          <div className="border-brand-muted/30 rounded-2xl border p-4 sm:p-5">
            <TypeForm />
          </div>
        </div>
      </Container>
    </Section>
  );
}
