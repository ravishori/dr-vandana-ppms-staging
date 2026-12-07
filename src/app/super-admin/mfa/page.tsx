import { InternalMfaForm } from "@/components/internal/InternalAuthForms";
import { requireInternalAuthStage } from "@/lib/internal/session";

export const dynamic = "force-dynamic";

export default async function SuperAdminMfaPage({
  searchParams,
}: {
  searchParams: Promise<{ enroll?: string }>;
}) {
  await requireInternalAuthStage("super-admin", "mfa");
  const { enroll } = await searchParams;
  return <InternalMfaForm portal="super-admin" enroll={enroll === "1"} />;
}
