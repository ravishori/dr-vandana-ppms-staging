import { PasswordRecoveryForm } from "@/components/identity/PasswordRecoveryForm";

export default function ForgotPasswordPage() {
  return <PasswordRecoveryForm role="PATIENT" loginHref="/patient/login" />;
}
