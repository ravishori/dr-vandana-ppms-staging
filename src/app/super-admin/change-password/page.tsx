import { InternalChangePasswordForm } from "@/components/internal/InternalAuthForms";
import { requireInternalAuthStage } from "@/lib/internal/session";

export const dynamic = "force-dynamic";

export default async function SuperAdminChangePasswordPage() {
  await requireInternalAuthStage("super-admin", "password");
  return <InternalChangePasswordForm portal="super-admin" />;
}
