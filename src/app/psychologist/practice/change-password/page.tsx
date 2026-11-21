import { PracticeChangePasswordForm } from "@/components/identity/PracticeAuthForms";
import { requirePsychologistAuthStage } from "@/lib/practice/page-session";

export const dynamic = "force-dynamic";

export default async function PsychologistChangePasswordPage() {
  await requirePsychologistAuthStage("password");
  return <PracticeChangePasswordForm role="PSYCHOLOGIST" />;
}
