import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";
import { changePatientStatus, PATIENT_MESSAGES, updatePatientProfile } from "@/lib/practice/patient-management";

/**
 * Form layer for the patient pages: turns browser FormData into service input and the service result into a small, fixed-string
 * state for the browser. Only the fields named below are read (any other field, including an actor or status override, is
 * ignored). Raw input is never echoed back. No Next.js imports, so it is unit-testable.
 */
export type PatientFormKind = "profile" | "status";

export type PatientFormState = {
  status: "idle" | "ok" | "error" | "conflict";
  message: string;
  fields?: string[];
  /** "duplicate" or "upcoming": the form shows an explicit Confirm button. */
  conflict?: "duplicate" | "upcoming";
  duplicates?: string[];
  upcoming?: number;
};

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

export async function runPatientForm(
  ctx: IdentityContext,
  principal: AuthorizationPrincipal | null,
  kind: PatientFormKind,
  form: FormData,
  ip?: string | null,
): Promise<PatientFormState> {
  const publicId = text(form, "patientPublicId");
  if (kind === "profile") {
    const result = await updatePatientProfile(
      ctx,
      principal,
      publicId,
      {
        displayName: text(form, "displayName"),
        dateOfBirth: text(form, "dateOfBirth"),
        gender: text(form, "gender"),
        emergencyContact: text(form, "emergencyContact"),
        expectedUpdatedAt: text(form, "expectedUpdatedAt"),
        acknowledgeDuplicate: text(form, "acknowledge") === "yes",
      },
      ip,
    );
    if (result.ok) return { status: "ok", message: result.message };
    if (result.code === "DUPLICATE") return { status: "conflict", message: result.message, conflict: "duplicate", duplicates: result.detail?.duplicates };
    return { status: "error", message: result.message, fields: result.fields };
  }
  const result = await changePatientStatus(
    ctx,
    principal,
    publicId,
    {
      to: text(form, "to"),
      reason: text(form, "reason") || undefined,
      expectedUpdatedAt: text(form, "expectedUpdatedAt"),
      acknowledgeUpcoming: text(form, "acknowledge") === "yes",
    },
    ip,
  );
  if (result.ok) return { status: "ok", message: result.message };
  if (result.code === "UPCOMING_APPOINTMENTS") return { status: "conflict", message: result.message, conflict: "upcoming", upcoming: result.detail?.upcoming };
  return { status: "error", message: result.message ?? PATIENT_MESSAGES.failed, fields: result.fields };
}
