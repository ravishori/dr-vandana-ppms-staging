"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";

import {
  loadBookingSlotsAction,
  loadNextAvailableDaysAction,
  requestAppointmentAction,
} from "@/app/patient/appointments/actions";
import { AppointmentField, appointmentControlClassName } from "@/components/appointment/AppointmentField";
import { IdentityShell, identityButtonClassName } from "@/components/identity/IdentityShell";
import type { BookingViewResult } from "@/lib/appointments/patient-booking-view";

type ReadyView = Extract<BookingViewResult, { state: "READY" }>;
type Slot = { start: string; end: string };
type NextDay = { date: string; slotCount: number; firstStart: string };

const TZ = "Asia/Kolkata";
const clock = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const longDate = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
const shortDate = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" });

const dayInstant = (date: string) => new Date(`${date}T12:00:00+05:30`);
const times = (slot: Slot) => `${clock.format(new Date(slot.start))}–${clock.format(new Date(slot.end))}`;

/** A fresh idempotency key: the same key is kept for a retry of the SAME request, a new one after any refusal. */
function newKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function PatientBookingForm({ view, initialKey }: { view: ReadyView; initialKey: string }) {
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);
  const [typeId, setTypeId] = useState(view.types[0].publicId);
  const [date, setDate] = useState("");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [selected, setSelected] = useState("");
  const [loadedDate, setLoadedDate] = useState("");
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nextDays, setNextDays] = useState<NextDay[] | null>(null);
  const [nextNote, setNextNote] = useState<string | null>(null);
  const [key, setKey] = useState(initialKey);
  const [confirmation, setConfirmation] = useState<{ publicId: string; date: string; start: string; end: string; typeName: string; durationMinutes: number } | null>(null);

  const type = view.types.find((row) => row.publicId === typeId) ?? view.types[0];

  function loadSlots(forDate: string, typePublicId: string, keepError = false) {
    setSelected("");
    if (!keepError) setError(null);
    startTransition(async () => {
      const result = await loadBookingSlotsAction({ appointmentTypePublicId: typePublicId, dateLocal: forDate });
      setLoadedDate(forDate);
      if (!result.ok) {
        setSlots([]);
        setInfo(null);
        setError(result.message);
        return;
      }
      setSlots(result.slots);
      setInfo(result.slots.length === 0 ? (result.message ?? "No times are available on that date.") : null);
    });
  }

  function loadNextDays(typePublicId: string) {
    setNextDays(null);
    setNextNote(null);
    startTransition(async () => {
      const result = await loadNextAvailableDaysAction({ appointmentTypePublicId: typePublicId });
      if (!result.ok) {
        setNextDays([]);
        setNextNote(result.message);
        return;
      }
      setNextDays(result.days);
      setNextNote(result.message ?? null);
    });
  }

  const firstTypeId = view.types[0].publicId;
  useEffect(() => {
    let alive = true;
    void loadNextAvailableDaysAction({ appointmentTypePublicId: firstTypeId }).then((result) => {
      if (!alive) return;
      if (!result.ok) {
        setNextDays([]);
        setNextNote(result.message);
        return;
      }
      setNextDays(result.days);
      setNextNote(result.message ?? null);
    });
    return () => {
      alive = false;
    };
  }, [firstTypeId]);

  if (confirmation) {
    return (
      <IdentityShell kicker="Appointments" title="Appointment request recorded" wide>
        <p role="status">Your appointment request has been recorded.</p>
        <p>Reference: {confirmation.publicId}</p>
        <p>
          {confirmation.typeName} ({confirmation.durationMinutes} minutes)
          <br />
          {longDate.format(dayInstant(confirmation.date))}, {times(confirmation)} IST
        </p>
        <p>Status: appointment request pending. This is not a confirmed appointment.</p>
        <p>
          Appointment updates may be emailed after this request is recorded. WhatsApp messages are sent only with explicit opt-in and when the practice has
          activated WhatsApp.
        </p>
        <p>
          <Link className="underline" href="/patient/appointments">
            View my appointments
          </Link>
        </p>
      </IdentityShell>
    );
  }

  const chosen = slots.find((slot) => slot.start === selected);

  return (
    <IdentityShell kicker="Appointments" title="Request an appointment" wide>
      <p>
        Choose a type, a date and a time. All times are in <strong>{view.timezoneLabel}</strong>. The practice checks availability again when you submit,
        because times can be taken while you are choosing.
      </p>
      <form
        className="space-y-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (submitting.current || pending || !chosen) return; // one submission at a time
          submitting.current = true;
          startTransition(async () => {
            try {
              const result = await requestAppointmentAction({ appointmentTypePublicId: typeId, requestedStart: chosen.start, idempotencyKey: key });
              if (!result.ok) {
                setKey(newKey()); // a refused request must not block a different choice
                setError(`${result.message} We have refreshed the list of times.`);
                loadSlots(date, typeId, true);
                return;
              }
              setConfirmation({ publicId: result.appointment.publicId, date: result.appointment.date, start: result.appointment.start, end: result.appointment.end, typeName: result.appointment.appointmentType.name, durationMinutes: result.appointment.appointmentType.durationMinutes });
            } finally {
              submitting.current = false;
            }
          });
        }}
      >
        <div aria-live="polite" role="status" className="space-y-2">
          {error ? (
            <p role="alert" className="text-sm font-medium text-[color:var(--color-brand)]">
              {error}
            </p>
          ) : null}
        </div>

        <AppointmentField id="appointment-type" label="Appointment type" required>
          <select
            id="appointment-type"
            name="appointmentTypePublicId"
            required
            className={appointmentControlClassName}
            value={typeId}
            onChange={(event) => {
              setTypeId(event.target.value);
              setDate("");
              setSlots([]);
              setSelected("");
              setLoadedDate("");
              setInfo(null);
              setError(null);
              loadNextDays(event.target.value);
            }}
          >
            {view.types.map((row) => (
              <option key={row.publicId} value={row.publicId}>
                {row.name} ({row.durationMinutes} minutes)
              </option>
            ))}
          </select>
        </AppointmentField>

        <section aria-labelledby="next-days-heading" className="space-y-2">
          <h2 id="next-days-heading" className="text-base font-medium">
            Next available days
          </h2>
          {nextDays === null ? (
            <p className="text-text-muted">Looking for the next available days…</p>
          ) : nextDays.length === 0 ? (
            <p>{nextNote}</p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {nextDays.map((day) => (
                <li key={day.date}>
                  <button
                    type="button"
                    disabled={pending}
                    aria-pressed={date === day.date}
                    className="border-brand-muted/40 text-text min-h-[var(--touch-target-min)] rounded-[var(--radius-md)] border px-4 text-sm font-medium aria-pressed:bg-accent disabled:opacity-60"
                    onClick={() => {
                      setDate(day.date);
                      loadSlots(day.date, typeId);
                    }}
                  >
                    {shortDate.format(dayInstant(day.date))} · {day.slotCount} {day.slotCount === 1 ? "time" : "times"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <AppointmentField
          id="appointment-date"
          label="Or choose a date"
          required
          helperText={`You can choose dates from ${longDate.format(dayInstant(type.minDate))} to ${longDate.format(dayInstant(type.maxDate))}.`}
        >
          <input
            id="appointment-date"
            name="dateLocal"
            type="date"
            required
            aria-describedby="appointment-date-helper"
            min={type.minDate}
            max={type.maxDate}
            value={date}
            className={appointmentControlClassName}
            onChange={(event) => {
              setDate(event.target.value);
              setSlots([]);
              setSelected("");
              setLoadedDate("");
              setInfo(null);
            }}
          />
        </AppointmentField>
        <button
          type="button"
          className={identityButtonClassName}
          disabled={pending || !date}
          onClick={() => loadSlots(date, typeId)}
        >
          {pending ? "Loading…" : "Show available times"}
        </button>

        <div aria-live="polite" className="space-y-2">
          {info ? <p>{info}</p> : null}
          {loadedDate && slots.length > 0 ? (
            <fieldset className="space-y-2">
              <legend className="text-text block text-sm font-medium">
                Times on {longDate.format(dayInstant(loadedDate))} ({type.durationMinutes} minutes, IST)
              </legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {slots.map((slot) => (
                  <label
                    key={slot.start}
                    className="border-brand-muted/40 has-[:checked]:bg-accent has-[:focus-visible]:outline has-[:focus-visible]:outline-2 flex min-h-[var(--touch-target-min)] cursor-pointer items-center justify-center rounded-[var(--radius-md)] border px-2 text-sm"
                  >
                    <input
                      type="radio"
                      name="requestedStart"
                      value={slot.start}
                      checked={selected === slot.start}
                      onChange={() => setSelected(slot.start)}
                      className="sr-only"
                      required
                    />
                    {times(slot)}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
        </div>

        <div aria-live="polite">
          {chosen ? (
            <p className="border-brand-muted/40 rounded-[var(--radius-md)] border p-3">
              Your request: <strong>{type.name}</strong> ({type.durationMinutes} minutes) on <strong>{longDate.format(dayInstant(loadedDate))}</strong>, <strong>{times(chosen)} IST</strong>.
            </p>
          ) : null}
        </div>
        <button type="submit" disabled={pending || !chosen} className={identityButtonClassName}>
          {pending ? "Please wait…" : "Request appointment"}
        </button>
      </form>
    </IdentityShell>
  );
}
