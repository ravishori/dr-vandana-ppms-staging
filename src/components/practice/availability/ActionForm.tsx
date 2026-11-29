"use client";

import { useState, useTransition, type ReactNode } from "react";

import type { FormActionState } from "@/lib/appointments/availability-admin-form";
import { CONFLICT_LABELS } from "@/lib/appointments/availability-admin-form";

const when = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short", hour12: false });

export const buttonClass =
  "bg-accent text-text hover:bg-accent/90 inline-flex min-h-[var(--touch-target-min)] items-center justify-center rounded-[var(--radius-md)] px-5 text-sm font-medium disabled:opacity-60";
export const secondaryButtonClass =
  "border-brand-muted/40 text-text inline-flex min-h-[var(--touch-target-min)] items-center justify-center rounded-[var(--radius-md)] border px-5 text-sm font-medium disabled:opacity-60";
export const controlClass =
  "border-brand-muted/40 bg-surface text-text focus-visible:border-brand w-full rounded-[var(--radius-md)] border px-3 py-2 text-base outline-none";

/**
 * Wraps one availability form. The server action does all authorization and validation; this component only
 * shows the result. A conflict result lists the affected appointments and offers an explicit "Confirm" that resubmits the
 * same values with the acknowledgement token the SERVER issued (the server recomputes and may demand a fresh one).
 */
export function ActionForm({
  action,
  submitLabel,
  children,
  allowPreview = false,
  className,
  label,
  resetKey,
}: {
  action: (form: FormData) => Promise<FormActionState>;
  submitLabel: string;
  children: ReactNode;
  allowPreview?: boolean;
  className?: string;
  label: string;
  /** Changes when the server data changes: remounts only the inputs (fresh defaults) and keeps the status message. */
  resetKey?: string;
}) {
  const [state, setState] = useState<FormActionState | null>(null);
  const [pending, startTransition] = useTransition();
  const [okCount, setOkCount] = useState(0);

  return (
    <form
      aria-label={label}
      className={className ?? "space-y-4"}
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return; // prevents a double submission from this tab
        const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        const form = new FormData(event.currentTarget);
        form.set("intent", submitter?.value === "preview" ? "preview" : "save");
        if (state?.token && submitter?.value === "confirm") form.set("acknowledgementToken", state.token);
        startTransition(async () => {
          const result = await action(form);
          if (result.status === "ok") setOkCount((count) => count + 1); // clears add-forms after a successful save
          setState(result);
        });
      }}
    >
      <div key={`${resetKey ?? "form"}-${okCount}`} className="space-y-4">
        {children}
      </div>
      <div aria-live="polite" role="status" className="space-y-3">
        {state && state.status !== "idle" ? (
          <p className={state.status === "error" ? "text-sm font-medium text-[color:var(--color-brand)]" : "text-sm"}>
            {state.message}
            {state.fields && state.fields.length > 0 ? <span> Check: {state.fields.join(", ")}.</span> : null}
          </p>
        ) : null}
        {state?.conflicts && state.conflicts.length > 0 ? (
          <div className="border-brand-muted/40 rounded-[var(--radius-md)] border p-3">
            <p className="text-sm font-medium">Existing appointments that would be affected (they will not be changed or cancelled):</p>
            <ul className="mt-2 space-y-1 text-sm">
              {state.conflicts.map((conflict) => (
                <li key={`${conflict.publicId}-${conflict.kind}`}>
                  <span className="font-medium">{conflict.publicId}</span> · {when.format(new Date(conflict.start))} · {conflict.status.toLowerCase().replace("_", " ")} - {CONFLICT_LABELS[conflict.kind]}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-3">
        {state?.status === "conflict" || (state?.status === "preview" && (state.conflicts?.length ?? 0) > 0) ? (
          <>
            <button type="submit" value="confirm" disabled={pending} className={buttonClass}>
              {pending ? "Saving…" : "Confirm and save"}
            </button>
            <button type="button" disabled={pending} className={secondaryButtonClass} onClick={() => setState(null)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button type="submit" value="save" disabled={pending} className={buttonClass}>
              {pending ? "Saving…" : submitLabel}
            </button>
            {allowPreview ? (
              <button type="submit" value="preview" disabled={pending} className={secondaryButtonClass}>
                Check impact first
              </button>
            ) : null}
          </>
        )}
      </div>
    </form>
  );
}
