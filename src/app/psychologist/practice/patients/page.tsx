import Link from "next/link";

import { PracticeNav } from "@/components/practice/PracticeNav";
import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { PATIENT_STATUS_LABELS } from "@/lib/practice/patient-constants";
import { listPatientDirectory } from "@/lib/practice/patient-management";
import { requireAuthorizedPracticeSession } from "@/lib/practice/session";

export const dynamic = "force-dynamic";

const dateFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" });
const fieldClass =
  "border-brand-muted/40 bg-surface text-text focus-visible:border-brand w-full rounded-[var(--radius-md)] border px-3 py-2 text-base outline-none";
const buttonClass =
  "bg-accent text-text hover:bg-accent/90 inline-flex min-h-[var(--touch-target-min)] items-center justify-center rounded-[var(--radius-md)] px-5 text-sm font-medium";
const linkButtonClass =
  "border-brand-muted/40 text-text inline-flex min-h-[var(--touch-target-min)] items-center justify-center rounded-[var(--radius-md)] border px-5 text-sm font-medium";

type SearchParams = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function PracticePatientsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const session = await requireAuthorizedPracticeSession();
  const params = await searchParams;
  const pageNumber = Number.parseInt(one(params.page) ?? "1", 10);
  const result = await listPatientDirectory(session.ctx, session.principal, {
    q: one(params.q),
    status: one(params.status),
    upcoming: one(params.upcoming) === "1",
    page: Number.isFinite(pageNumber) ? pageNumber : 1,
  });
  const link = (page: number) => {
    if (!result.ok) return "#";
    const query = new URLSearchParams();
    if (result.query.q) query.set("q", result.query.q);
    if (result.query.status) query.set("status", result.query.status);
    if (result.query.upcoming) query.set("upcoming", "1");
    if (page > 1) query.set("page", String(page));
    const text = query.toString();
    return `/psychologist/practice/patients${text ? `?${text}` : ""}`;
  };
  const filtered = result.ok && Boolean(result.query.q || result.query.status || result.query.upcoming);
  return (
    <Section className="pt-12 md:pt-16">
      <Container>
        <PracticeNav current="/psychologist/practice/patients" />
        <h1>Patients</h1>
        <p className="text-text-muted mt-3 max-w-2xl text-sm leading-relaxed">
          Patients who have booked with you. Demographics, contact details and appointment history; no clinical records.
        </p>

        <form
          method="get"
          action="/psychologist/practice/patients"
          role="search"
          aria-label="Search patients"
          className="mt-6 grid gap-3 sm:grid-cols-[2fr_1fr_auto_auto] sm:items-end"
        >
          <div>
            <label htmlFor="q" className="text-sm font-medium">
              Search
            </label>
            <input
              id="q"
              name="q"
              type="search"
              maxLength={80}
              defaultValue={result.ok ? result.query.q : ""}
              placeholder="Name, patient ID or email"
              className={fieldClass}
            />
          </div>
          <div>
            <label htmlFor="status" className="text-sm font-medium">
              Status
            </label>
            <select id="status" name="status" defaultValue={result.ok ? result.query.status : ""} className={fieldClass}>
              <option value="">All statuses</option>
              {Object.entries(PATIENT_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <label className="flex min-h-[var(--touch-target-min)] items-center gap-2 text-sm">
            <input type="checkbox" name="upcoming" value="1" defaultChecked={result.ok && result.query.upcoming} />
            Has upcoming appointment
          </label>
          <div className="flex gap-2">
            <button type="submit" className={buttonClass}>
              Search
            </button>
            {filtered ? (
              <Link href="/psychologist/practice/patients" className={linkButtonClass}>
                Clear
              </Link>
            ) : null}
          </div>
        </form>

        {!result.ok ? (
          <p role="alert" className="mt-8">
            {result.message}
          </p>
        ) : result.total === 0 ? (
          <p className="mt-8" role="status">
            {filtered ? "No patients match your search. Try different words or clear the filters." : "No patients have booked yet."}
          </p>
        ) : (
          <>
            <p className="text-text-muted mt-6 text-sm" role="status">
              {result.total} patient{result.total === 1 ? "" : "s"}
              {filtered ? " found" : ""} · page {result.page} of {result.pageCount}
            </p>
            <ul className="mt-2 divide-y">
              {result.items.map((patient) => (
                <li key={patient.publicId} className="py-3">
                  <Link
                    href={`/psychologist/practice/patients/${patient.publicId}`}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 underline-offset-4 hover:underline"
                  >
                    <span>
                      <span className="font-medium">{patient.displayName}</span>
                      <span className="text-text-muted ml-2 text-xs">{patient.publicId}</span>
                      {patient.status !== "ACTIVE" ? (
                        <span className="border-brand-muted/40 ml-2 rounded-full border px-2 py-0.5 text-xs">
                          {PATIENT_STATUS_LABELS[patient.status] ?? patient.status}
                        </span>
                      ) : null}
                    </span>
                    <span className="text-text-muted text-sm">
                      {patient.appointmentCount} appointment{patient.appointmentCount === 1 ? "" : "s"}
                      {patient.nextAppointmentAt
                        ? ` · next ${dateFormat.format(new Date(patient.nextAppointmentAt))}`
                        : patient.lastAppointmentAt
                          ? ` · latest ${dateFormat.format(new Date(patient.lastAppointmentAt))}`
                          : ""}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {result.pageCount > 1 ? (
              <nav aria-label="Pagination" className="mt-6 flex items-center justify-between gap-3">
                {result.page > 1 ? (
                  <Link href={link(result.page - 1)} className={linkButtonClass} rel="prev">
                    Previous
                  </Link>
                ) : (
                  <span />
                )}
                {result.page < result.pageCount ? (
                  <Link href={link(result.page + 1)} className={linkButtonClass} rel="next">
                    Next
                  </Link>
                ) : null}
              </nav>
            ) : null}
          </>
        )}
      </Container>
    </Section>
  );
}
