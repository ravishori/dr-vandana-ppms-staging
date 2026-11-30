import Link from "next/link";
import { notFound } from "next/navigation";

import { changePatientStatusAction, updatePatientProfileAction } from "@/app/psychologist/practice/patients/actions";
import { PatientProfileForm, PatientStatusForm } from "@/components/practice/patients/PatientForms";
import { PracticeNav } from "@/components/practice/PracticeNav";
import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { GENDER_LABELS, PATIENT_STATUS_LABELS } from "@/lib/practice/patient-constants";
import { getPatientProfile } from "@/lib/practice/patient-management";
import { requireAuthorizedPracticeSession } from "@/lib/practice/session";

export const dynamic = "force-dynamic";

const day = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" });
const when = (iso: string, timezone: string) =>
  new Intl.DateTimeFormat("en-IN", { timeZone: timezone, dateStyle: "medium", timeStyle: "short", hour12: false }).format(new Date(iso));

export default async function PracticePatientProfilePage({ params }: { params: Promise<{ publicId: string }> }) {
  const { publicId } = await params;
  const session = await requireAuthorizedPracticeSession();
  const p = await getPatientProfile(session.ctx, session.principal, publicId);
  if (!p.ok) {
    if (p.code === "NOT_FOUND") notFound();
    return (
      <Section className="pt-12 md:pt-16">
        <Container>
          <PracticeNav current="/psychologist/practice/patients" />
          <h1>Patient</h1>
          <p role="alert" className="mt-6">
            {p.message}
          </p>
        </Container>
      </Section>
    );
  }
  const detail = (label: string, value: string | null, extra?: string) => (
    <div>
      <dt className="text-text-muted">{label}</dt>
      <dd>
        {value ?? <span className="text-text-muted">Not recorded</span>}
        {extra ? <span className="text-text-muted ml-2 text-xs">{extra}</span> : null}
      </dd>
    </div>
  );
  return (
    <Section className="pt-12 md:pt-16">
      <Container className="max-w-3xl">
        <PracticeNav current="/psychologist/practice/patients" />
        <p>
          <Link href="/psychologist/practice/patients" className="text-sm underline">
            ← All patients
          </Link>
        </p>
        <p className="text-text-muted mt-4 text-sm font-medium tracking-[0.18em] uppercase">Patient</p>
        <h1 className="mt-2">{p.displayName}</h1>
        <p className="text-text-muted mt-1 text-sm">
          {p.publicId} · {PATIENT_STATUS_LABELS[p.status] ?? p.status}
        </p>

        <h2 className="mt-10 text-xl">Details</h2>
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
          {detail("Email", p.email, p.emailVerified ? "verified" : "not verified")}
          {detail("Mobile", p.mobile, p.mobile ? (p.mobileVerified ? "verified" : "not verified") : undefined)}
          {detail("Date of birth", p.dateOfBirth)}
          {detail("Gender", p.gender ? (GENDER_LABELS[p.gender] ?? p.gender) : null)}
          {detail("Emergency contact", p.emergencyContact)}
          {detail("Registered", day.format(new Date(p.registeredAt)))}
          {detail("Last sign-in", p.lastLoginAt ? day.format(new Date(p.lastLoginAt)) : null)}
        </dl>

        <h2 className="mt-10 text-xl">Appointment history</h2>
        {p.history.length === 0 ? (
          <p className="mt-4" role="status">
            No appointments yet.
          </p>
        ) : (
          <>
            <p className="text-text-muted mt-2 text-sm">
              {p.appointmentCount} with you · {p.upcomingOpenCount} upcoming
            </p>
            <ul className="mt-2 divide-y">
              {p.history.map((appointment) => (
                <li key={appointment.publicId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 text-sm">
                  <Link href={`/psychologist/practice/appointments/${appointment.publicId}`} className="underline underline-offset-4">
                    {when(appointment.startsAt, appointment.timezone)}
                  </Link>
                  <span className="text-text-muted">
                    {appointment.typeName} · {appointment.statusLabel}
                  </span>
                </li>
              ))}
            </ul>
            {p.historyTruncated ? <p className="text-text-muted mt-2 text-sm">Showing the latest 100 appointments.</p> : null}
          </>
        )}

        <h2 className="mt-10 text-xl">Edit details</h2>
        <div className="mt-4">
          <PatientProfileForm action={updatePatientProfileAction} patient={p} />
        </div>

        <h2 className="mt-10 text-xl">Status</h2>
        <p className="text-text-muted mt-2 text-sm">
          Suspending or archiving blocks the patient&apos;s sign-in and ends their active sessions. It does not cancel appointments.
        </p>
        <div className="mt-4">
          <PatientStatusForm
            action={changePatientStatusAction}
            patient={{ publicId: p.publicId, status: p.status, statusUpdatedAt: p.statusUpdatedAt, allowedMoves: p.allowedStatusMoves }}
          />
        </div>
      </Container>
    </Section>
  );
}
