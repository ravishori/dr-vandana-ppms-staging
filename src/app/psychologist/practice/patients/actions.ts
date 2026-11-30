"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { getClientIpFromHeaders } from "@/lib/appointment-abuse";
import { runPatientForm, type PatientFormKind, type PatientFormState } from "@/lib/practice/patient-form";
import { loadAuthorizedPracticeSession } from "@/lib/practice/session";

/**
 * Every action validates the practice session (cookie -> database session, MFA state, forced password change, role,
 * permission) and passes the authenticated principal to the service, which authorizes again. The acting psychologist is
 * always the session principal; nothing in the form names the actor.
 */
async function run(kind: PatientFormKind, form: FormData): Promise<PatientFormState> {
  const session = await loadAuthorizedPracticeSession();
  if (!session.ok) return { status: "error", message: session.message };
  const ip = getClientIpFromHeaders(await headers());
  const result = await runPatientForm(session.ctx, session.principal, kind, form, ip);
  if (result.status === "ok") {
    revalidatePath("/psychologist/practice/patients");
    revalidatePath("/psychologist/practice/patients/[publicId]", "page");
  }
  return result;
}

export async function updatePatientProfileAction(form: FormData): Promise<PatientFormState> {
  return run("profile", form);
}

export async function changePatientStatusAction(form: FormData): Promise<PatientFormState> {
  return run("status", form);
}
