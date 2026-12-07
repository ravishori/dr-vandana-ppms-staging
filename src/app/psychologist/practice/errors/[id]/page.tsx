import Link from "next/link";
import { notFound } from "next/navigation";

import { ErrorResolutionForm } from "@/components/practice/ErrorResolutionForm";
import { PracticeNav } from "@/components/practice/PracticeNav";
import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { getError } from "@/lib/observability/error-admin";
import { requireAuthorizedPracticeSession } from "@/lib/practice/session";

export const dynamic = "force-dynamic";

const when = (date: Date | null) => (date ? new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "medium", hour12: false }).format(date) : "—");

export default async function PracticeErrorDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireAuthorizedPracticeSession();
  const result = await getError(session.ctx, session.principal, id);
  if (!result.ok) {
    if (result.code === "NOT_FOUND") notFound();
    return (
      <Section className="pt-12 md:pt-16">
        <Container>
          <PracticeNav current="/psychologist/practice/errors" />
          <h1>Error</h1>
          <p role="alert" className="mt-6">
            {result.message}
          </p>
        </Container>
      </Section>
    );
  }
  const e = result.row;
  const detail = (label: string, value: string | number | null | undefined) => (
    <div>
      <dt className="text-text-muted">{label}</dt>
      <dd className="break-words">{value ?? "—"}</dd>
    </div>
  );
  return (
    <Section className="pt-12 md:pt-16">
      <Container className="max-w-3xl">
        <PracticeNav current="/psychologist/practice/errors" />
        <p>
          <Link href="/psychologist/practice/errors" className="text-sm underline">
            ← All errors
          </Link>
        </p>
        <h1 className="mt-4">{e.code}</h1>
        <p className="text-text-muted mt-1 text-sm">
          {e.severity} · {e.component} · {e.category}
        </p>
        <p className="mt-4 text-sm">{e.message}</p>
        <dl className="mt-6 grid gap-3 text-sm sm:grid-cols-2">
          {detail("Reference (latest correlation ID)", e.correlationId)}
          {detail("Error ID", e.errorUuid)}
          {detail("Occurrences", e.occurrenceCount)}
          {detail("Environment", e.environment)}
          {detail("First seen", when(e.firstSeenAt))}
          {detail("Last seen", when(e.lastSeenAt))}
          {detail("Route", e.route)}
          {detail("HTTP", [e.httpMethod, e.httpStatus].filter(Boolean).join(" ") || null)}
          {detail("Exception type", e.exceptionType)}
          {detail("Status", e.resolutionStatus)}
          {detail("Resolved at", when(e.resolvedAt))}
        </dl>
        {e.sanitizedMetadata ? (
          <>
            <h2 className="mt-8 text-lg">Context</h2>
            <pre className="bg-surface mt-2 overflow-x-auto rounded p-3 text-xs">{JSON.stringify(e.sanitizedMetadata, null, 2)}</pre>
          </>
        ) : null}
        {e.sanitizedStackTrace ? (
          <>
            <h2 className="mt-8 text-lg">Stack frames</h2>
            <pre className="bg-surface mt-2 overflow-x-auto rounded p-3 text-xs">{e.sanitizedStackTrace}</pre>
          </>
        ) : null}
        <h2 className="mt-8 text-lg">Resolution</h2>
        <div className="mt-3">
          <ErrorResolutionForm id={e.id} status={e.resolutionStatus} note={e.resolutionNote} />
        </div>
      </Container>
    </Section>
  );
}
