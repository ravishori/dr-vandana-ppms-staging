import { InternalMfaForm } from "@/components/internal/InternalAuthForms";
import { requireInternalAuthStage } from "@/lib/internal/session";

export const dynamic = "force-dynamic";

export default async function StaffMfaPage({
  searchParams,
}: {
  searchParams: Promise<{ enroll?: string }>;
}) {
  await requireInternalAuthStage("staff", "mfa");
  const { enroll } = await searchParams;
  return <InternalMfaForm portal="staff" enroll={enroll === "1"} />;
}
