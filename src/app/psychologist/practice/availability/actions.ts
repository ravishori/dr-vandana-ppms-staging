"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";

import { getClientIpFromHeaders } from "@/lib/appointment-abuse";
import {
  runAvailabilityForm,
  type AvailabilityFormKind,
  type FormActionState,
} from "@/lib/appointments/availability-admin-form";
import { loadAuthorizedPracticeSession } from "@/lib/practice/session";

/**
 * Every exported action independently (1) validates the practice session (cookie -> database session, MFA state, forced
 * password change, role, permission) and (2) hands the authenticated principal to the service, which authorizes again.
 * The acting psychologist is ALWAYS the session principal; no psychologist id is read from the form.
 */
async function run(kind: AvailabilityFormKind, form: FormData): Promise<FormActionState> {
  const session = await loadAuthorizedPracticeSession();
  if (!session.ok) {
    return { status: "error", message: session.message };
  }
  const ip = getClientIpFromHeaders(await headers());
  const result = await runAvailabilityForm(session.ctx, session.principal, kind, form, ip);
  if (result.status === "ok") {
    revalidatePath("/psychologist/practice/availability");
  }
  return result;
}

export async function saveWeeklyHoursAction(form: FormData): Promise<FormActionState> {
  return run("hours", form);
}
export async function addAvailabilityExceptionAction(form: FormData): Promise<FormActionState> {
  return run("exceptionAdd", form);
}
export async function removeAvailabilityExceptionAction(form: FormData): Promise<FormActionState> {
  return run("exceptionRemove", form);
}
export async function saveBookingRulesAction(form: FormData): Promise<FormActionState> {
  return run("rules", form);
}
export async function saveAppointmentTypeAction(form: FormData): Promise<FormActionState> {
  return run("typeSave", form);
}
export async function setAppointmentTypeActiveAction(form: FormData): Promise<FormActionState> {
  return run("typeActive", form);
}
