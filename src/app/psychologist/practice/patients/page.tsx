import { PracticeNav } from "@/components/practice/PracticeNav";
import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { listPracticePatients } from "@/lib/appointments/practice-overview";
import { requireAuthorizedPracticeSession } from "@/lib/practice/session";

export const dynamic = "force-dynamic";

const dateFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" });

export default async function PracticePatientsPage() {
  const session = await requireAuthorizedPracticeSession();
  const result = await listPracticePatients(session.ctx, session.principal);
  return (
    <Section className="pt-12 md:pt-16">
      <Container>
        <PracticeNav current="/psychologist/practice/patients" />
        <h1>Patients</h1>
        <p className="text-text-muted mt-3 max-w-2xl text-sm leading-relaxed">
          Patients who have booked with you. Names and appointment counts only; no clinical records.
        </p>
        {!result.ok ? (
          <p className="mt-8">{result.message}</p>
        ) : result.items.length === 0 ? (
          <p className="mt-8">No patients have booked yet.</p>
        ) : (
          <ul className="mt-8 divide-y">
            {result.items.map((patient) => (
              <li key={patient.publicId} className="flex flex-wrap items-baseline justify-between gap-2 py-3">
                <span className="font-medium">{patient.displayName}</span>
                <span className="text-text-muted text-sm">
                  {patient.appointmentCount} appointment{patient.appointmentCount === 1 ? "" : "s"}
                  {patient.lastAppointmentAt
                    ? ` · latest ${dateFormat.format(new Date(patient.lastAppointmentAt))}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Container>
    </Section>
  );
}
