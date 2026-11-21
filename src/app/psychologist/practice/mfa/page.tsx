import { MfaForm } from "@/components/identity/PracticeAuthForms";
import { requirePsychologistAuthStage } from "@/lib/practice/page-session";

export const dynamic = "force-dynamic";

type PageProps = {
  searchParams: Promise<{ enroll?: string }>;
};

export default async function PsychologistMfaPage({ searchParams }: PageProps) {
  await requirePsychologistAuthStage("mfa");
  const { enroll } = await searchParams;
  return <MfaForm role="PSYCHOLOGIST" enroll={enroll === "1"} />;
}
