import { eq } from "drizzle-orm";
import Link from "next/link";

import { PracticeNav } from "@/components/practice/PracticeNav";
import { Container } from "@/components/ui/Container";
import { Section } from "@/components/ui/Section";
import { users } from "@/lib/identity/schema";
import { requireAuthorizedPracticeSession } from "@/lib/practice/session";

export const dynamic = "force-dynamic";

export default async function PracticeSettingsPage() {
  const session = await requireAuthorizedPracticeSession();
  const [account] = await session.ctx.db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, session.principal.userId))
    .limit(1);
  return (
    <Section className="pt-12 md:pt-16">
      <Container>
        <PracticeNav current="/psychologist/practice/settings" />
        <h1>Settings</h1>
        <dl className="mt-8 space-y-4 text-sm">
          <div>
            <dt className="text-text-muted">Signed in as</dt>
            <dd className="font-medium">{account?.email ?? "your account"}</dd>
          </div>
          <div>
            <dt className="text-text-muted">Password</dt>
            <dd>
              <Link className="underline" href="/psychologist/practice/change-password">
                Change password
              </Link>
            </dd>
          </div>
        </dl>
      </Container>
    </Section>
  );
}
