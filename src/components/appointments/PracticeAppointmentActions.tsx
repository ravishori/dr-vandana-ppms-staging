"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  acceptRescheduleAppointmentAction,
  cancelAppointmentAction,
  completeAppointmentAction,
  confirmAppointmentAction,
  declineRescheduleAppointmentAction,
  loadRescheduleSlotsAction,
  markNoShowAction,
  rejectAppointmentAction,
  rescheduleAppointmentAction,
} from "@/app/psychologist/practice/appointments/actions";
import { AppointmentField, appointmentControlClassName } from "@/components/appointment/AppointmentField";
import { identityButtonClassName } from "@/components/identity/IdentityShell";
import { PRACTICE_REASON_LABELS } from "@/lib/appointments/practice-reasons";
import type { AppointmentAction } from "@/lib/appointments/state-machine";

function formatSlot(startIso: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-IN", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(startIso));
}

const secondaryClass =
  "border-brand-muted/40 text-text inline-flex min-h-[var(--touch-target-min)] items-center justify-center rounded-[var(--radius-md)] border px-5 text-sm font-medium disabled:opacity-60";

type Panel = null | "cancel" | "reject" | "reschedule";

function ReasonFields({ idPrefix, required }: { idPrefix: string; required: boolean }) {
  return (
    <>
      <AppointmentField id={`${idPrefix}-reason`} label={required ? "Reason" : "Reason (optional)"} required={required}>
        <select id={`${idPrefix}-reason`} name="reasonCode" required={required} defaultValue="" className={appointmentControlClassName}>
          <option value="" disabled={required}>
            {required ? "Choose a reason" : "No reason"}
          </option>
          {Object.entries(PRACTICE_REASON_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </AppointmentField>
      <AppointmentField id={`${idPrefix}-note`} label="Note (optional, shown in the history)">
        <input id={`${idPrefix}-note`} name="reasonNote" maxLength={200} autoComplete="off" className={appointmentControlClassName} />
      </AppointmentField>
    </>
  );
}

export function PracticeAppointmentActions({
  publicId,
  version,
  actions,
  timezone,
  proposedStart,
  proposedEnd,
}: {
  publicId: string;
  version: number;
  actions: AppointmentAction[];
  timezone: string;
  proposedStart?: string | null;
  proposedEnd?: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [slots, setSlots] = useState<{ start: string; end: string }[] | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const can = (action: AppointmentAction) => actions.includes(action);

  function run(task: () => Promise<{ ok: boolean; message: string }>) {
    startTransition(async () => {
      const result = await task();
      setMessage({ ok: result.ok, text: result.message });
      if (result.ok) {
        setPanel(null);
        setSlots(null);
        router.refresh();
      }
    });
  }
  const text = (form: FormData, name: string) => String(form.get(name) ?? "");
  const open = (next: Panel) => {
    setPanel(panel === next ? null : next);
    setMessage(null);
    setSlots(null);
  };

  return (
    <div className="mt-8 space-y-4">
      {message ? (
        <p role={message.ok ? "status" : "alert"} aria-live="polite" className="text-sm" data-state={message.ok ? "ok" : "error"}>
          {message.ok ? "✓ " : ""}
          {message.text}
        </p>
      ) : null}
      {pending ? (
        <p className="text-text-muted text-sm" role="status">
          Working…
        </p>
      ) : null}
      {proposedStart ? (
        <p className="text-sm">
          Requested new time: {formatSlot(proposedStart, timezone)}
          {proposedEnd ? ` – ${formatSlot(proposedEnd, timezone)}` : ""}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {can("CONFIRM") ? (
          <button type="button" disabled={pending} className={identityButtonClassName} onClick={() => run(() => confirmAppointmentAction({ publicId, expectedVersion: version }))}>
            Confirm
          </button>
        ) : null}
        {can("ACCEPT_RESCHEDULE") ? (
          <button type="button" disabled={pending} className={identityButtonClassName} onClick={() => run(() => acceptRescheduleAppointmentAction({ publicId, expectedVersion: version }))}>
            Accept requested time
          </button>
        ) : null}
        {can("DECLINE_RESCHEDULE") ? (
          <button type="button" disabled={pending} className={secondaryClass} onClick={() => run(() => declineRescheduleAppointmentAction({ publicId, expectedVersion: version }))}>
            Keep current time
          </button>
        ) : null}
        {can("COMPLETE") ? (
          <button type="button" disabled={pending} className={identityButtonClassName} onClick={() => run(() => completeAppointmentAction({ publicId, expectedVersion: version }))}>
            Mark completed
          </button>
        ) : null}
        {can("NO_SHOW") ? (
          <button type="button" disabled={pending} className={secondaryClass} onClick={() => run(() => markNoShowAction({ publicId, expectedVersion: version }))}>
            Mark no-show
          </button>
        ) : null}
        {can("RESCHEDULE") ? (
          <button type="button" disabled={pending} aria-expanded={panel === "reschedule"} className={secondaryClass} onClick={() => open("reschedule")}>
            Reschedule…
          </button>
        ) : null}
        {can("REJECT") ? (
          <button type="button" disabled={pending} aria-expanded={panel === "reject"} className={secondaryClass} onClick={() => open("reject")}>
            Decline request…
          </button>
        ) : null}
        {can("CANCEL") ? (
          <button type="button" disabled={pending} aria-expanded={panel === "cancel"} className={secondaryClass} onClick={() => open("cancel")}>
            Cancel appointment…
          </button>
        ) : null}
      </div>

      {panel === "cancel" ? (
        <form
          aria-label="Cancel appointment"
          className="border-brand-muted/30 space-y-4 rounded-[var(--radius-md)] border p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending) return;
            const form = new FormData(event.currentTarget);
            run(() => cancelAppointmentAction({ publicId, expectedVersion: version, reasonCode: text(form, "reasonCode"), reasonNote: text(form, "reasonNote") }));
          }}
        >
          <p className="text-sm">The patient is told this appointment was cancelled and the time becomes free.</p>
          <ReasonFields idPrefix="cancel" required />
          <div className="flex gap-3">
            <button type="submit" disabled={pending} className={identityButtonClassName}>
              Confirm cancellation
            </button>
            <button type="button" disabled={pending} className={secondaryClass} onClick={() => setPanel(null)}>
              Keep appointment
            </button>
          </div>
        </form>
      ) : null}

      {panel === "reject" ? (
        <form
          aria-label="Decline request"
          className="border-brand-muted/30 space-y-4 rounded-[var(--radius-md)] border p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending) return;
            const form = new FormData(event.currentTarget);
            run(() => rejectAppointmentAction({ publicId, expectedVersion: version, reasonCode: text(form, "reasonCode"), reasonNote: text(form, "reasonNote") }));
          }}
        >
          <ReasonFields idPrefix="reject" required={false} />
          <div className="flex gap-3">
            <button type="submit" disabled={pending} className={identityButtonClassName}>
              Decline request
            </button>
            <button type="button" disabled={pending} className={secondaryClass} onClick={() => setPanel(null)}>
              Back
            </button>
          </div>
        </form>
      ) : null}

      {panel === "reschedule" ? (
        <form
          aria-label="Reschedule appointment"
          className="border-brand-muted/30 space-y-4 rounded-[var(--radius-md)] border p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending) return;
            const form = new FormData(event.currentTarget);
            run(() =>
              rescheduleAppointmentAction({
                publicId,
                expectedVersion: version,
                requestedStart: text(form, "requestedStart"),
                reasonCode: text(form, "reasonCode"),
                reasonNote: text(form, "reasonNote"),
              }),
            );
          }}
        >
          <p className="text-sm">Only times that are free and inside your working hours are offered.</p>
          <AppointmentField id="reschedule-date" label="New date" required>
            <input id="reschedule-date" name="dateLocal" type="date" required className={appointmentControlClassName} />
          </AppointmentField>
          <button
            type="button"
            disabled={pending}
            className={secondaryClass}
            onClick={(event) => {
              const form = event.currentTarget.form;
              if (!form) return;
              const dateLocal = text(new FormData(form), "dateLocal");
              if (!dateLocal) {
                setMessage({ ok: false, text: "Choose a date first." });
                return;
              }
              startTransition(async () => {
                const result = await loadRescheduleSlotsAction({ publicId, dateLocal });
                if (!result.ok || !("slots" in result)) {
                  setSlots(null);
                  setMessage({ ok: false, text: result.ok ? "No times are available on that date." : result.message });
                  return;
                }
                setSlots(result.slots);
                setMessage(result.slots.length === 0 ? { ok: false, text: "No times are available on that date." } : null);
              });
            }}
          >
            Show times
          </button>
          {slots && slots.length > 0 ? (
            <AppointmentField id="reschedule-slot" label="New time" required>
              <select id="reschedule-slot" name="requestedStart" required className={appointmentControlClassName}>
                {slots.map((slot) => (
                  <option key={slot.start} value={slot.start}>
                    {formatSlot(slot.start, timezone)} – {formatSlot(slot.end, timezone)}
                  </option>
                ))}
              </select>
            </AppointmentField>
          ) : null}
          <ReasonFields idPrefix="reschedule" required />
          <div className="flex gap-3">
            <button type="submit" disabled={pending || !slots || slots.length === 0} className={identityButtonClassName}>
              Confirm new time
            </button>
            <button type="button" disabled={pending} className={secondaryClass} onClick={() => setPanel(null)}>
              Back
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
