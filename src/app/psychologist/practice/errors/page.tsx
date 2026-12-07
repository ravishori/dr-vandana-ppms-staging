import Link from "next/link";

import { PracticeNav } from "@/components/practice/PracticeNav";
import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { listErrors } from "@/lib/observability/error-admin";
import { RESOLUTION_STATUSES, SEVERITIES } from "@/lib/observability/error-store";
import { requireAuthorizedPracticeSession } from "@/lib/practice/session";

export const dynamic = "force-dynamic";

const when = (date: Date) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short", hour12: false }).format(date);
const fieldClass = "border-brand-muted/40 bg-surface text-text focus-visible:border-brand w-full rounded-[var(--radius-md)] border px-3 py-2 text-base outline-none";
const buttonClass = "bg-accent text-text hover:bg-accent/90 inline-flex min-h-[var(--touch-target-min)] items-center justify-center rounded-[var(--radius-md)] px-5 text-sm font-medium";
const linkClass = "border-brand-muted/40 text-text inline-flex min-h-[var(--touch-target-min)] items-center justify-center rounded-[var(--radius-md)] border px-5 text-sm font-medium";

type Params = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function PracticeErrorsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requireAuthorizedPracticeSession();
  const params = await searchParams;
  const result = await listErrors(session.ctx, session.principal, {
    severity: one(params.severity),
    status: one(params.status),
    component: one(params.component),
    category: one(params.category),
    from: one(params.from),
    to: one(params.to),
    q: one(params.q),
    page: Number.parseInt(one(params.page) ?? "1", 10),
  });
  const link = (page: number) => {
    if (!result.ok) return "#";
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(result.filters)) if (key !== "page" && value) query.set(key, String(value));
    if (page > 1) query.set("page", String(page));
    return `/psychologist/practice/errors${query.toString() ? `?${query}` : ""}`;
  };
  const f = result.ok ? result.filters : null;
  const filtered = Boolean(f && (f.severity || f.status || f.component || f.category || f.from || f.to || f.q));
  return (
    <Section className="pt-12 md:pt-16">
      <Container>
        <PracticeNav current="/psychologist/practice/errors" />
        <h1>Error log</h1>
        <p className="text-text-muted mt-3 max-w-2xl text-sm leading-relaxed">
          Technical problems recorded by the website. Entries hold only sanitised technical information: never passwords, personal details or appointment content. Use the reference (correlation ID) shown to a visitor to find the matching entry.
        </p>
        <form method="get" action="/psychologist/practice/errors" role="search" aria-label="Filter errors" className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="lg:col-span-2">
            <label htmlFor="q" className="text-sm font-medium">
              Reference, code or text
            </label>
            <input id="q" name="q" type="search" maxLength={80} defaultValue={f?.q ?? ""} placeholder="ERR-…, DATABASE_QUERY_FAILED" className={fieldClass} />
          </div>
          <div>
            <label htmlFor="severity" className="text-sm font-medium">
              Severity
            </label>
            <select id="severity" name="severity" defaultValue={f?.severity ?? ""} className={fieldClass}>
              <option value="">All</option>
              {SEVERITIES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="status" className="text-sm font-medium">
              Status
            </label>
            <select id="status" name="status" defaultValue={f?.status ?? ""} className={fieldClass}>
              <option value="">All</option>
              {RESOLUTION_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="component" className="text-sm font-medium">
              Component
            </label>
            <input id="component" name="component" maxLength={30} defaultValue={f?.component ?? ""} placeholder="API, DATABASE, EMAIL…" className={fieldClass} />
          </div>
          <div>
            <label htmlFor="category" className="text-sm font-medium">
              Category
            </label>
            <input id="category" name="category" maxLength={30} defaultValue={f?.category ?? ""} placeholder="INTEGRATION…" className={fieldClass} />
          </div>
          <div>
            <label htmlFor="from" className="text-sm font-medium">
              From
            </label>
            <input id="from" name="from" type="date" defaultValue={f?.from ?? ""} className={fieldClass} />
          </div>
          <div>
            <label htmlFor="to" className="text-sm font-medium">
              To
            </label>
            <input id="to" name="to" type="date" defaultValue={f?.to ?? ""} className={fieldClass} />
          </div>
          <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
            <button type="submit" className={buttonClass}>
              Filter
            </button>
            {filtered ? (
              <Link href="/psychologist/practice/errors" className={linkClass}>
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
          <p role="status" className="mt-8 text-sm">
            {filtered ? "No errors match these filters." : "No errors have been recorded."}
          </p>
        ) : (
          <>
            <p role="status" className="text-text-muted mt-6 text-sm">
              {result.total} error{result.total === 1 ? "" : "s"} · page {result.page} of {result.pageCount}
            </p>
            <ul className="mt-2 divide-y">
              {result.rows.map((row) => (
                <li key={row.id} className="py-3 text-sm">
                  <Link href={`/psychologist/practice/errors/${row.id}`} className="block underline-offset-4 hover:underline">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <span>
                        <span className="font-medium">{row.severity}</span> · {row.component} · {row.code}
                      </span>
                      <span className="text-text-muted">
                        {row.resolutionStatus} · {row.occurrenceCount}× · last {when(row.lastSeenAt)}
                      </span>
                    </span>
                    <span className="text-text-muted mt-1 block">{row.message}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {result.pageCount > 1 ? (
              <nav aria-label="Pagination" className="mt-6 flex items-center justify-between gap-3">
                {result.page > 1 ? (
                  <Link href={link(result.page - 1)} className={linkClass} rel="prev">
                    Previous
                  </Link>
                ) : (
                  <span />
                )}
                {result.page < result.pageCount ? (
                  <Link href={link(result.page + 1)} className={linkClass} rel="next">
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
