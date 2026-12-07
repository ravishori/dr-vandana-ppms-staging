import Link from "next/link";
import type { ReactNode } from "react";

import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { internalLogoutAction } from "@/app/internal-auth/actions";
import { PORTALS, type PortalId } from "@/lib/internal/portals";

export type NavItem = { href: string; label: string };

export const NAV: Record<PortalId, NavItem[]> = {
  "super-admin": [
    { href: "", label: "Dashboard" },
    { href: "/accounts", label: "Administrators" },
    { href: "/roles", label: "Roles" },
    { href: "/settings", label: "Settings" },
    { href: "/errors", label: "Errors" },
    { href: "/security", label: "Security log" },
    { href: "/activity", label: "Activity" },
    { href: "/health", label: "Health" },
  ],
  admin: [
    { href: "", label: "Dashboard" },
    { href: "/errors", label: "Errors" },
    { href: "/appointments", label: "Appointments" },
    { href: "/messages", label: "Messages" },
    { href: "/reports", label: "Reports" },
    { href: "/accounts", label: "Staff accounts" },
    { href: "/health", label: "Health" },
  ],
  staff: [{ href: "", label: "Today and upcoming" }],
};

export const fieldClass =
  "border-brand-muted/40 bg-surface text-text focus-visible:border-brand w-full rounded-[var(--radius-md)] border px-3 py-2 text-base outline-none";
export const buttonClass =
  "bg-accent text-text hover:bg-accent/90 inline-flex min-h-[var(--touch-target-min)] items-center justify-center rounded-[var(--radius-md)] px-5 text-sm font-medium disabled:opacity-60";
export const linkClass =
  "border-brand-muted/40 text-text inline-flex min-h-[var(--touch-target-min)] items-center justify-center rounded-[var(--radius-md)] border px-5 text-sm font-medium";
export const when = (date: Date | string | null) =>
  date
    ? new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "medium",
        timeStyle: "short",
        hour12: false,
      }).format(new Date(date))
    : "—";

export function InternalShell({
  portal,
  current,
  title,
  intro,
  children,
}: {
  portal: PortalId;
  current: string;
  title: string;
  intro?: string;
  children: ReactNode;
}) {
  const base = PORTALS[portal].base;
  return (
    <Section className="pt-12 md:pt-16">
      <Container>
        <nav
          aria-label={`${PORTALS[portal].role} navigation`}
          className="border-brand-muted/30 mb-8 flex flex-wrap items-center gap-2 border-b pb-4"
        >
          {NAV[portal].map((item) => {
            const href = `${base}${item.href}`;
            const active =
              item.href === "" ? current === base : current.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={
                  active
                    ? "bg-brand text-background rounded-full px-3 py-1.5 text-sm"
                    : "border-brand-muted/40 text-text rounded-full border px-3 py-1.5 text-sm"
                }
              >
                {item.label}
              </Link>
            );
          })}
          <form
            className="ml-auto"
            action={internalLogoutAction.bind(null, portal)}
          >
            <button
              type="submit"
              className="border-brand-muted/40 text-text rounded-full border px-3 py-1.5 text-sm"
            >
              Sign out
            </button>
          </form>
        </nav>
        <h1>{title}</h1>
        {intro ? (
          <p className="text-text-muted mt-3 max-w-2xl text-sm leading-relaxed">
            {intro}
          </p>
        ) : null}
        <div className="mt-6">{children}</div>
      </Container>
    </Section>
  );
}

export function Counts({
  title,
  values,
}: {
  title: string;
  values: Record<string, number>;
}) {
  const entries = Object.entries(values);
  return (
    <div>
      <h2 className="text-lg">{title}</h2>
      {entries.length === 0 ? (
        <p className="text-text-muted mt-2 text-sm">None.</p>
      ) : (
        <dl className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          {entries.map(([key, value]) => (
            <div key={key} className="border-brand-muted/30 rounded border p-3">
              <dt className="text-text-muted">{key}</dt>
              <dd className="text-xl">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export function Denied({ message }: { message: string }) {
  return (
    <p role="alert" className="mt-4">
      {message}
    </p>
  );
}

export function Pager({
  base,
  page,
  hasNext,
  extra,
}: {
  base: string;
  page: number;
  hasNext: boolean;
  extra?: string;
}) {
  const link = (p: number) => `${base}?${extra ? `${extra}&` : ""}page=${p}`;
  return (
    <nav
      aria-label="Pagination"
      className="mt-6 flex items-center justify-between gap-3"
    >
      {page > 1 ? (
        <Link href={link(page - 1)} className={linkClass} rel="prev">
          Previous
        </Link>
      ) : (
        <span />
      )}
      {hasNext ? (
        <Link href={link(page + 1)} className={linkClass} rel="next">
          Next
        </Link>
      ) : null}
    </nav>
  );
}
