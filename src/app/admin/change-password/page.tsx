import { InternalChangePasswordForm } from "@/components/internal/InternalAuthForms";
import { requireInternalAuthStage } from "@/lib/internal/session";

export const dynamic = "force-dynamic";

export default async function AdminChangePasswordPage() {
  await requireInternalAuthStage("admin", "password");
  return <InternalChangePasswordForm portal="admin" />;
}
