import { InternalMfaForm } from "@/components/internal/InternalAuthForms";
import { requireInternalAuthStage } from "@/lib/internal/session";

export const dynamic = "force-dynamic";

export default async function AdminMfaPage({
  searchParams,
}: {
  searchParams: Promise<{ enroll?: string }>;
}) {
  await requireInternalAuthStage("admin", "mfa");
  const { enroll } = await searchParams;
  return <InternalMfaForm portal="admin" enroll={enroll === "1"} />;
}
