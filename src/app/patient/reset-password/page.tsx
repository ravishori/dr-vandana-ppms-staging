import { redirect } from "next/navigation";

/** Link-based reset was replaced by the emailed one-time code flow. */
export default function ResetPasswordPage() {
  redirect("/patient/forgot-password");
}
