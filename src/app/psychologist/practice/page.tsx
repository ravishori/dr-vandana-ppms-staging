import Link from "next/link";

import { PracticeNav } from "@/components/practice/PracticeNav";
import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { getPracticeOverview } from "@/lib/appointments/practice-overview";
import { requireAuthorizedPracticeSession } from "@/lib/practice/session";

export const dynamic = "force-dynamic";

export default async function PsychologistPracticeDashboardPage() {
  const session = await requireAuthorizedPracticeSession();
  const overview = await getPracticeOverview(session.ctx, session.principal);
  const tiles = overview.ok
    ? [
        { label: "Today", value: overview.today, href: "/psychologist/practice/appointments?filter=today" },
        { label: "Pending requests", value: overview.pending, href: "/psychologist/practice/appointments?filter=pending" },
        { label: "Upcoming", value: overview.upcoming, href: "/psychologist/practice/appointments?filter=upcoming" },
        { label: "Patients", value: overview.patients, href: "/psychologist/practice/patients" },
      ]
    : [];
  return (
    <Section className="pt-12 md:pt-16">
      <Container>
        <PracticeNav current="/psychologist/practice" />
        <h1>Practice dashboard</h1>
        <p className="text-text-muted mt-3 max-w-2xl text-sm leading-relaxed">
          Operational overview only. Clinical notes and records are not available in this release.
        </p>
        {overview.ok ? (
          <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {tiles.map((tile) => (
              <li key={tile.label} className="border-brand-muted/30 rounded-2xl border p-5">
                <Link href={tile.href} className="block">
                  <span className="text-3xl font-semibold">{tile.value}</span>
                  <span className="text-text-muted mt-1 block text-sm">{tile.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-8">{overview.message}</p>
        )}
      </Container>
    </Section>
  );
}
