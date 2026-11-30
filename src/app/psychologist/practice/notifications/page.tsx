import { PracticeNav } from "@/components/practice/PracticeNav";
import { RunNotificationsButton } from "@/components/practice/RunNotificationsButton";
import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { getNotificationOverview, type DeliveryRow } from "@/lib/notifications/overview";
import { requireAuthorizedPracticeSession } from "@/lib/practice/session";

export const dynamic = "force-dynamic";

const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short", hour12: false }).format(new Date(iso));
const STATUS_LABELS: Record<string, string> = {
  PENDING: "Waiting",
  PROCESSING: "Sending",
  RETRY: "Will retry",
  SENT: "Sent",
  FAILED: "Failed",
  DEAD: "Failed",
  SKIPPED: "Not sent",
};

function Row({ row }: { row: DeliveryRow }) {
  return (
    <li className="py-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span>
          <span className="font-medium">{row.event}</span> · {row.recipientRole} · {row.appointmentPublicId}
        </span>
        <span className="text-text-muted">
          {STATUS_LABELS[row.status] ?? row.status}
          {row.attempts > 0 ? ` · ${row.attempts} attempt${row.attempts === 1 ? "" : "s"}` : ""} · {when(row.sentAt ?? row.updatedAt)}
        </span>
      </div>
      {row.explanation ? <p className="text-text-muted mt-1">{row.explanation}</p> : null}
      {row.nextAttemptAt && row.status === "RETRY" ? <p className="text-text-muted mt-1">Next attempt: {when(row.nextAttemptAt)}</p> : null}
    </li>
  );
}

export default async function PracticeNotificationsPage() {
  const session = await requireAuthorizedPracticeSession();
  const result = await getNotificationOverview(session.ctx, session.principal);
  return (
    <Section className="pt-12 md:pt-16">
      <Container>
        <PracticeNav current="/psychologist/practice/notifications" />
        <h1>Messages to patients</h1>
        <p className="text-text-muted mt-3 max-w-2xl text-sm leading-relaxed">
          Appointment emails: request received, confirmed, rescheduled, cancelled, declined and reminders. This page shows what happened to each message. It never shows email addresses or message text.
        </p>
        {!result.ok ? (
          <p role="alert" className="mt-8">
            {result.message}
          </p>
        ) : (
          <>
            <dl className="mt-6 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4" aria-label={`Last ${result.days} days`}>
              {[
                ["Sent", result.counts.SENT ?? 0],
                ["Waiting or retrying", result.queued],
                ["Failed", (result.counts.DEAD ?? 0) + (result.counts.FAILED ?? 0)],
                ["Not sent", result.counts.SKIPPED ?? 0],
              ].map(([label, value]) => (
                <div key={String(label)} className="border-brand-muted/30 rounded-[var(--radius-md)] border p-3">
                  <dt className="text-text-muted">{label}</dt>
                  <dd className="text-2xl">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-text-muted mt-2 text-xs">Counts cover the last {result.days} days.</p>
            <div className="mt-6">
              <RunNotificationsButton />
            </div>
            <h2 className="mt-10 text-xl">Needs attention</h2>
            {result.attention.length === 0 ? (
              <p className="mt-3 text-sm" role="status">
                Nothing needs attention.
              </p>
            ) : (
              <ul className="mt-2 divide-y">
                {result.attention.map((row, index) => (
                  <Row key={`${row.appointmentPublicId}-${row.event}-${row.recipientRole}-${index}`} row={row} />
                ))}
              </ul>
            )}
            <h2 className="mt-10 text-xl">Recently sent</h2>
            {result.recentSent.length === 0 ? (
              <p className="mt-3 text-sm" role="status">
                No messages have been sent yet.
              </p>
            ) : (
              <ul className="mt-2 divide-y">
                {result.recentSent.map((row, index) => (
                  <Row key={`${row.appointmentPublicId}-${row.event}-${row.recipientRole}-${index}`} row={row} />
                ))}
              </ul>
            )}
          </>
        )}
      </Container>
    </Section>
  );
}
