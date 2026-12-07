import { InternalChangePasswordForm } from "@/components/internal/InternalAuthForms";
import { requireInternalAuthStage } from "@/lib/internal/session";

export const dynamic = "force-dynamic";

export default async function StaffChangePasswordPage() {
  await requireInternalAuthStage("staff", "password");
  return <InternalChangePasswordForm portal="staff" />;
}
