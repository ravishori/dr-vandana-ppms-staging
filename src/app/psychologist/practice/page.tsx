import { redirect } from "next/navigation";

/** Landing point after sign-in. The appointments page validates the session itself. */
export default function PsychologistPracticeIndexPage() {
  redirect("/psychologist/practice/appointments");
}
