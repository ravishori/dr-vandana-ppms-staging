"use client";

import { useState } from "react";

import {
  addAvailabilityExceptionAction,
  removeAvailabilityExceptionAction,
  saveAppointmentTypeAction,
  saveBookingRulesAction,
  saveWeeklyHoursAction,
  setAppointmentTypeActiveAction,
} from "@/app/psychologist/practice/availability/actions";
import { ActionForm, controlClass } from "@/components/practice/availability/ActionForm";

const DAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function Field({ id, label, children, hint }: { id: string; label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-text block text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? <p className="text-text-muted text-xs">{hint}</p> : null}
    </div>
  );
}

export function WeeklyHoursForm({
  day,
}: {
  day: { dayOfWeek: number; active: boolean; opensLocal: string; closesLocal: string; breaks: { startsLocal: string; endsLocal: string }[]; revision: string };
}) {
  const id = `day${day.dayOfWeek}`;
  const rows = Math.min(6, day.breaks.length + 1);
  return (
    <ActionForm resetKey={day.revision} action={saveWeeklyHoursAction} submitLabel={`Save ${DAYS[day.dayOfWeek]}`} allowPreview label={`${DAYS[day.dayOfWeek]} working hours`}>
      <input type="hidden" name="dayOfWeek" value={day.dayOfWeek} />
      <input type="hidden" name="expectedRevision" value={day.revision} />
      <fieldset className="space-y-3">
        <legend className="text-base font-medium">{DAYS[day.dayOfWeek]}</legend>
        <label className="flex min-h-[var(--touch-target-min)] items-center gap-3 text-sm">
          <input type="checkbox" name="active" defaultChecked={day.active} className="h-5 w-5" />
          Open for appointments
        </label>
        <div className="grid grid-cols-2 gap-3 sm:max-w-md">
          <Field id={`${id}-opens`} label="Opens">
            <input id={`${id}-opens`} name="opensLocal" type="time" step={300} required defaultValue={day.opensLocal} className={controlClass} />
          </Field>
          <Field id={`${id}-closes`} label="Closes">
            <input id={`${id}-closes`} name="closesLocal" type="time" step={300} required defaultValue={day.closesLocal} className={controlClass} />
          </Field>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">Breaks (leave blank if none)</p>
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="grid grid-cols-2 gap-3 sm:max-w-md">
              <Field id={`${id}-bs${i}`} label={`Break ${i + 1} from`}>
                <input id={`${id}-bs${i}`} name={`breakStart${i}`} type="time" step={300} defaultValue={day.breaks[i]?.startsLocal ?? ""} className={controlClass} />
              </Field>
              <Field id={`${id}-be${i}`} label={`Break ${i + 1} to`}>
                <input id={`${id}-be${i}`} name={`breakEnd${i}`} type="time" step={300} defaultValue={day.breaks[i]?.endsLocal ?? ""} className={controlClass} />
              </Field>
            </div>
          ))}
        </div>
      </fieldset>
    </ActionForm>
  );
}

export function ExceptionAddForm({ minDate, maxDate }: { minDate: string; maxDate: string }) {
  const [kind, setKind] = useState("FULL_DAY_CLOSURE");
  return (
    <ActionForm action={addAvailabilityExceptionAction} submitLabel="Add" allowPreview label="Add a date off or special hours">
      <fieldset className="space-y-3">
        <legend className="text-base font-medium">Add a date off or special hours</legend>
        <Field id="ex-kind" label="What is changing?">
          <select id="ex-kind" name="kind" value={kind} onChange={(e) => setKind(e.target.value)} className={controlClass}>
            <option value="FULL_DAY_CLOSURE">Closed all day (holiday or leave)</option>
            <option value="CUSTOM_AVAILABILITY">Different hours on one date</option>
            <option value="UNAVAILABLE_PERIOD">Time off from – to</option>
          </select>
        </Field>
        {kind !== "UNAVAILABLE_PERIOD" ? (
          <Field id="ex-date" label="Date">
            <input id="ex-date" name="localDate" type="date" required min={minDate} max={maxDate} className={controlClass} />
          </Field>
        ) : null}
        {kind === "CUSTOM_AVAILABILITY" ? (
          <div className="grid grid-cols-2 gap-3 sm:max-w-md">
            <Field id="ex-opens" label="Opens">
              <input id="ex-opens" name="opensLocal" type="time" step={300} required className={controlClass} />
            </Field>
            <Field id="ex-closes" label="Closes">
              <input id="ex-closes" name="closesLocal" type="time" step={300} required className={controlClass} />
            </Field>
          </div>
        ) : null}
        {kind === "UNAVAILABLE_PERIOD" ? (
          <div className="grid grid-cols-2 gap-3 sm:max-w-xl">
            <Field id="ex-sd" label="From date">
              <input id="ex-sd" name="startDate" type="date" required min={minDate} max={maxDate} className={controlClass} />
            </Field>
            <Field id="ex-st" label="From time">
              <input id="ex-st" name="startTime" type="time" step={300} required className={controlClass} />
            </Field>
            <Field id="ex-ed" label="To date">
              <input id="ex-ed" name="endDate" type="date" required min={minDate} max={maxDate} className={controlClass} />
            </Field>
            <Field id="ex-et" label="To time">
              <input id="ex-et" name="endTime" type="time" step={300} required className={controlClass} />
            </Field>
          </div>
        ) : null}
        <Field id="ex-note" label="Note (optional, only you see it)">
          <input id="ex-note" name="note" type="text" maxLength={200} className={controlClass} />
        </Field>
      </fieldset>
    </ActionForm>
  );
}

export function ExceptionRemoveForm({ id, summary }: { id: string; summary: string }) {
  return (
    <ActionForm action={removeAvailabilityExceptionAction} submitLabel="Remove" allowPreview className="inline-block" label={`Remove ${summary}`}>
      <input type="hidden" name="exceptionId" value={id} />
    </ActionForm>
  );
}

export function RulesForm({
  rules,
}: {
  rules: { slotGranularityMinutes: number | null; minimumNoticeMinutes: number | null; maximumAdvanceDays: number | null; cancellationMinimumNoticeMinutes: number | null; revision: string };
}) {
  return (
    <ActionForm resetKey={rules.revision} action={saveBookingRulesAction} submitLabel="Save booking rules" label="Booking rules">
      <input type="hidden" name="expectedRevision" value={rules.revision} />
      <fieldset className="grid gap-3 sm:max-w-xl sm:grid-cols-2">
        <legend className="mb-2 text-base font-medium">Booking rules</legend>
        <Field id="r-step" label="Time slots start every (minutes)" hint="5 to 120">
          <input id="r-step" name="slotGranularityMinutes" type="number" min={5} max={120} defaultValue={rules.slotGranularityMinutes ?? ""} className={controlClass} />
        </Field>
        <Field id="r-notice" label="Minimum notice (minutes)" hint="0 to 43200">
          <input id="r-notice" name="minimumNoticeMinutes" type="number" min={0} max={43200} defaultValue={rules.minimumNoticeMinutes ?? ""} className={controlClass} />
        </Field>
        <Field id="r-advance" label="Patients can book up to (days ahead)" hint="1 to 730">
          <input id="r-advance" name="maximumAdvanceDays" type="number" min={1} max={730} defaultValue={rules.maximumAdvanceDays ?? ""} className={controlClass} />
        </Field>
        <Field id="r-cancel" label="Cancellation notice (minutes)" hint="0 to 43200">
          <input id="r-cancel" name="cancellationMinimumNoticeMinutes" type="number" min={0} max={43200} defaultValue={rules.cancellationMinimumNoticeMinutes ?? ""} className={controlClass} />
        </Field>
      </fieldset>
    </ActionForm>
  );
}

type TypeProps = {
  publicId?: string;
  name: string;
  description: string;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  active?: boolean;
  revision?: string;
};

export function TypeForm({ type }: { type?: TypeProps }) {
  const key = type?.publicId ?? "new";
  return (
    <ActionForm resetKey={type?.revision ?? "new"} action={saveAppointmentTypeAction} submitLabel={type ? "Save type" : "Add type"} allowPreview={Boolean(type)} label={type ? `Appointment type ${type.name}` : "Add an appointment type"}>
      {type ? (
        <>
          <input type="hidden" name="publicId" value={type.publicId} />
          <input type="hidden" name="expectedRevision" value={type.revision} />
        </>
      ) : null}
      <fieldset className="grid gap-3 sm:max-w-2xl sm:grid-cols-2">
        <legend className="mb-2 text-base font-medium">{type ? type.name : "Add an appointment type"}{type && !type.active ? " (inactive)" : ""}</legend>
        <Field id={`${key}-name`} label="Name">
          <input id={`${key}-name`} name="name" required maxLength={80} defaultValue={type?.name ?? ""} className={controlClass} />
        </Field>
        <Field id={`${key}-dur`} label="Length (minutes)" hint="5 to 480">
          <input id={`${key}-dur`} name="durationMinutes" type="number" required min={5} max={480} defaultValue={type?.durationMinutes ?? 50} className={controlClass} />
        </Field>
        <Field id={`${key}-desc`} label="Description" >
          <input id={`${key}-desc`} name="description" maxLength={500} defaultValue={type?.description ?? ""} className={controlClass} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field id={`${key}-bb`} label="Buffer before (min)">
            <input id={`${key}-bb`} name="bufferBeforeMinutes" type="number" required min={0} max={240} defaultValue={type?.bufferBeforeMinutes ?? 0} className={controlClass} />
          </Field>
          <Field id={`${key}-ba`} label="Buffer after (min)">
            <input id={`${key}-ba`} name="bufferAfterMinutes" type="number" required min={0} max={240} defaultValue={type?.bufferAfterMinutes ?? 10} className={controlClass} />
          </Field>
        </div>
      </fieldset>
    </ActionForm>
  );
}

export function TypeActiveForm({ publicId, active, revision, name }: { publicId: string; active: boolean; revision: string; name: string }) {
  return (
    <ActionForm resetKey={revision} action={setAppointmentTypeActiveAction} submitLabel={active ? "Deactivate" : "Activate"} allowPreview={active} className="inline-block" label={`${active ? "Deactivate" : "Activate"} ${name}`}>
      <input type="hidden" name="publicId" value={publicId} />
      <input type="hidden" name="expectedRevision" value={revision} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
    </ActionForm>
  );
}
