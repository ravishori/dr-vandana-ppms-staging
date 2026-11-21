import { PasswordRecoveryForm } from "@/components/identity/PasswordRecoveryForm";

export default function PsychologistForgotPasswordPage() {
  return <PasswordRecoveryForm role="PSYCHOLOGIST" loginHref="/psychologist/practice/login" />;
}
