"use client";

import { useState, useTransition, type ReactNode } from "react";

import { buttonClass, controlClass, secondaryButtonClass } from "@/components/practice/availability/ActionForm";
import type { PatientFormState } from "@/lib/practice/patient-form";
import { GENDER_LABELS, GENDER_OPTIONS, PATIENT_STATUS_LABELS, STATUS_REASONS, STATUS_REASON_LABELS } from "@/lib/practice/patient-constants";

const FIELD_ERRORS: Record<string, string> = {
  displayName: "Enter a name of 2 to 100 characters without special symbols.",
  dateOfBirth: "Enter a valid date of birth that is not in the future.",
  gender: "Choose one of the listed options.",
  emergencyContact: "Use up to 200 characters without special symbols.",
  reason: "Choose a reason.",
  expectedUpdatedAt: "Reload the page and try again.",
};

function StatusMessage({ state }: { state: PatientFormState | null }) {
  if (!state || state.status === "idle") return null;
  const tone = state.status === "ok" ? "text-brand" : "text-text";
  return (
    <p role={state.status === "ok" ? "status" : "alert"} aria-live="polite" className={`${tone} text-sm`} data-state={state.status}>
      {state.status === "ok" ? "✓ " : ""}
      {state.message}
      {state.conflict === "upcoming" && state.upcoming ? ` (${state.upcoming} upcoming)` : ""}
    </p>
  );
}

function Field({ label, htmlFor, error, hint, children }: { label: string; htmlFor: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? <p className="text-text-muted text-xs">{hint}</p> : null}
      {error ? (
        <p id={`${htmlFor}-error`} className="text-sm">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function PatientProfileForm({
  action,
  patient,
}: {
  action: (form: FormData) => Promise<PatientFormState>;
  patient: { publicId: string; displayName: string; dateOfBirth: string | null; gender: string | null; emergencyContact: string | null; profileUpdatedAt: string };
}) {
  const [state, setState] = useState<PatientFormState | null>(null);
  const [pending, startTransition] = useTransition();
  const errors = new Set(state?.status === "error" ? (state.fields ?? []) : []);
  const submit = (form: FormData, acknowledge: boolean) => {
    if (acknowledge) form.set("acknowledge", "yes");
    startTransition(async () => setState(await action(form)));
  };
  return (
    <form
      aria-label="Edit patient details"
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        submit(new FormData(event.currentTarget), false);
      }}
    >
      <input type="hidden" name="patientPublicId" value={patient.publicId} />
      <input type="hidden" name="expectedUpdatedAt" value={patient.profileUpdatedAt} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name" htmlFor="displayName" error={errors.has("displayName") ? FIELD_ERRORS.displayName : undefined}>
          <input id="displayName" name="displayName" required minLength={2} maxLength={100} defaultValue={patient.displayName} className={controlClass} aria-invalid={errors.has("displayName")} autoComplete="off" />
        </Field>
        <Field label="Date of birth" htmlFor="dateOfBirth" error={errors.has("dateOfBirth") ? FIELD_ERRORS.dateOfBirth : undefined}>
          <input id="dateOfBirth" name="dateOfBirth" type="date" min="1900-01-01" defaultValue={patient.dateOfBirth ?? ""} className={controlClass} aria-invalid={errors.has("dateOfBirth")} />
        </Field>
        <Field label="Gender" htmlFor="gender" error={errors.has("gender") ? FIELD_ERRORS.gender : undefined}>
          <select id="gender" name="gender" defaultValue={patient.gender ?? ""} className={controlClass}>
            <option value="">Not recorded</option>
            {GENDER_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {GENDER_LABELS[option]}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Emergency contact"
          htmlFor="emergencyContact"
          hint="Name and phone number, up to 200 characters."
          error={errors.has("emergencyContact") ? FIELD_ERRORS.emergencyContact : undefined}
        >
          <input id="emergencyContact" name="emergencyContact" maxLength={200} defaultValue={patient.emergencyContact ?? ""} className={controlClass} aria-invalid={errors.has("emergencyContact")} autoComplete="off" />
        </Field>
      </div>
      <p className="text-text-muted text-xs">Email and mobile number are the patient&apos;s sign-in details and cannot be changed here.</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={buttonClass} disabled={pending}>
          {pending ? "Saving…" : "Save changes"}
        </button>
        {state?.conflict === "duplicate" ? (
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={pending}
            onClick={(event) => {
              const form = event.currentTarget.form;
              if (form) submit(new FormData(form), true);
            }}
          >
            Save anyway
          </button>
        ) : null}
      </div>
      {state?.conflict === "duplicate" && state.duplicates?.length ? (
        <p className="text-text-muted text-sm">Matching patient: {state.duplicates.join(", ")}</p>
      ) : null}
      <StatusMessage state={state} />
    </form>
  );
}

export function PatientStatusForm({
  action,
  patient,
}: {
  action: (form: FormData) => Promise<PatientFormState>;
  patient: { publicId: string; status: string; statusUpdatedAt: string; allowedMoves: string[] };
}) {
  const [state, setState] = useState<PatientFormState | null>(null);
  const [pending, startTransition] = useTransition();
  const [target, setTarget] = useState<string | null>(null);
  if (patient.allowedMoves.length === 0) {
    return (
      <p className="text-text-muted text-sm">
        {patient.status === "DISABLED"
          ? "This record is archived. Archiving is final in this screen."
          : "The status of a patient who has not finished verification is changed by the patient completing it."}
      </p>
    );
  }
  const needsReason = target !== null && target !== "ACTIVE";
  const run = (form: FormData, acknowledge: boolean) => {
    if (acknowledge) form.set("acknowledge", "yes");
    startTransition(async () => {
      const result = await action(form);
      setState(result);
      if (result.status === "ok") setTarget(null);
    });
  };
  const verb = (to: string) => (to === "ACTIVE" ? "Reactivate" : to === "SUSPENDED" ? "Suspend" : "Archive");
  return (
    <form
      aria-label="Change patient status"
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending || !target) return;
        run(new FormData(event.currentTarget), false);
      }}
    >
      <input type="hidden" name="patientPublicId" value={patient.publicId} />
      <input type="hidden" name="expectedUpdatedAt" value={patient.statusUpdatedAt} />
      <input type="hidden" name="to" value={target ?? ""} />
      <div className="flex flex-wrap gap-2" role="group" aria-label="New status">
        {patient.allowedMoves.map((move) => (
          <button
            key={move}
            type="button"
            aria-pressed={target === move}
            className={target === move ? buttonClass : secondaryButtonClass}
            onClick={() => {
              setTarget(move);
              setState(null);
            }}
          >
            {verb(move)}
          </button>
        ))}
      </div>
      {target ? (
        <div className="space-y-3">
          <p className="text-sm">
            {verb(target)} this patient ({PATIENT_STATUS_LABELS[patient.status]} → {PATIENT_STATUS_LABELS[target]}).
            {target !== "ACTIVE" ? " Their sign-in is blocked and active sessions end. Appointments are not cancelled." : ""}
          </p>
          {needsReason ? (
            <Field label="Reason" htmlFor="reason" error={state?.status === "error" && state.fields?.includes("reason") ? FIELD_ERRORS.reason : undefined}>
              <select id="reason" name="reason" required defaultValue="" className={controlClass}>
                <option value="" disabled>
                  Choose a reason
                </option>
                {STATUS_REASONS.map((reason) => (
                  <option key={reason} value={reason}>
                    {STATUS_REASON_LABELS[reason]}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className={buttonClass} disabled={pending}>
              {pending ? "Saving…" : `Confirm: ${verb(target).toLowerCase()}`}
            </button>
            {state?.conflict === "upcoming" ? (
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={pending}
                onClick={(event) => {
                  const form = event.currentTarget.form;
                  if (form) run(new FormData(form), true);
                }}
              >
                Continue anyway
              </button>
            ) : null}
            <button type="button" className={secondaryButtonClass} disabled={pending} onClick={() => setTarget(null)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      <StatusMessage state={state} />
    </form>
  );
}
