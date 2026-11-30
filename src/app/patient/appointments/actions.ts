"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { requestAppointment } from "@/lib/appointments/booking";
import {
  getBookableSlots,
  getBookingView,
  getNextAvailableDays,
  type BookableSlotsResult,
  type NextDaysResult,
} from "@/lib/appointments/patient-booking-view";
import {
  APPOINTMENT_RATE_LIMITS,
  BOOKING_SAFE_MESSAGES,
  LIFECYCLE_SAFE_MESSAGES,
} from "@/lib/appointments/constants";
import {
  cancelAppointment,
  requestRescheduleAppointment,
} from "@/lib/appointments/lifecycle";
import {
  authorizePortalPatient,
  getPatientAppointmentDetail,
  listPatientAppointments,
  listPatientRescheduleSlots,
} from "@/lib/appointments/patient-portal";
import { getClientIpFromHeaders } from "@/lib/appointment-abuse";
import { createAppIdentityContext } from "@/lib/identity/runtime";
import { readPatientSessionCookie } from "@/lib/identity/cookies";
import { loadPrincipal } from "@/lib/identity/principal";
import { readSession } from "@/lib/identity/sessions";

export type BookingActionResult =
  | {
      ok: true;
      message: string;
      appointment: {
        publicId: string;
        appointmentType: { publicId: string; name: string; durationMinutes: number };
        date: string;
        start: string;
        end: string;
        timezone: string;
        status: "PENDING";
      };
    }
  | { ok: false; message: string; code?: string };

async function loadBookableSession() {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false as const, message: BOOKING_SAFE_MESSAGES.unauthenticated };
  }
  const session = await readSession(
    identity.ctx,
    await readPatientSessionCookie(),
  );
  if (!session) {
    return { ok: false as const, message: BOOKING_SAFE_MESSAGES.unauthenticated };
  }
  const principal = await loadPrincipal(identity.ctx, session);
  return { ok: true as const, ctx: identity.ctx, principal };
}

type BookableLoaded = Extract<Awaited<ReturnType<typeof loadBookableSession>>, { ok: true }>;

/** Read-only browsing budget (separate from the booking-mutation limit). The caller has already validated the session. */
async function withinBrowseBudget(loaded: BookableLoaded): Promise<boolean> {
  const ip = getClientIpFromHeaders(await headers());
  const limited = await loaded.ctx.rateLimit.consume(
    `appointment-browse:${loaded.principal.userId}:${ip}`,
    APPOINTMENT_RATE_LIMITS.availabilityBrowse.max,
    APPOINTMENT_RATE_LIMITS.availabilityBrowse.windowMs,
  );
  return limited.allowed;
}

/** Slots for one date, with a clear reason when there are none. Informational only: the booking re-checks everything. */
export async function loadBookingSlotsAction(input: {
  appointmentTypePublicId: string;
  dateLocal: string;
}): Promise<BookableSlotsResult> {
  const loaded = await loadBookableSession();
  if (!loaded.ok) {
    return { ok: false, code: "UNAUTHENTICATED", message: loaded.message };
  }
  if (!(await withinBrowseBudget(loaded))) {
    return { ok: false, code: "RATE_LIMITED", message: BOOKING_SAFE_MESSAGES.rateLimited };
  }
  return getBookableSlots(loaded.ctx, loaded.principal, input);
}

/** The next few dates with at least one bookable time, calculated on the server. */
export async function loadNextAvailableDaysAction(input: {
  appointmentTypePublicId: string;
}): Promise<NextDaysResult> {
  const loaded = await loadBookableSession();
  if (!loaded.ok) {
    return { ok: false, code: "UNAUTHENTICATED", message: loaded.message };
  }
  if (!(await withinBrowseBudget(loaded))) {
    return { ok: false, code: "RATE_LIMITED", message: BOOKING_SAFE_MESSAGES.rateLimited };
  }
  return getNextAvailableDays(loaded.ctx, loaded.principal, { appointmentTypePublicId: input.appointmentTypePublicId });
}

export async function requestAppointmentAction(input: {
  appointmentTypePublicId: string;
  requestedStart: string;
  idempotencyKey: string;
}): Promise<BookingActionResult> {
  const loaded = await loadBookableSession();
  if (!loaded.ok) {
    return loaded;
  }
  const result = await requestAppointment(loaded.ctx, {
    principal: loaded.principal,
    ipAddress: getClientIpFromHeaders(await headers()),
    appointmentTypePublicId: input.appointmentTypePublicId,
    requestedStart: input.requestedStart,
    idempotencyKey: input.idempotencyKey,
  });
  if (!result.ok) {
    return { ok: false, message: result.message, code: result.code };
  }
  return {
    ok: true,
    message: result.message,
    appointment: result.appointment,
  };
}

export async function requirePatientBookingSession() {
  const loaded = await loadBookableSession();
  if (!loaded.ok) {
    redirect("/patient/login");
  }
  const view = await getBookingView(loaded.ctx, loaded.principal);
  if (!view.ok) {
    redirect("/patient/login");
  }
  return { view };
}

export type PatientPortalActionResult =
  | { ok: true; message: string; status?: string; version?: number }
  | { ok: false; message: string };

async function loadPortalSession() {
  const loaded = await loadBookableSession();
  if (!loaded.ok) {
    return {
      ok: false as const,
      code: "UNAUTHENTICATED" as const,
      message: LIFECYCLE_SAFE_MESSAGES.sessionExpired,
    };
  }
  const authorized = await authorizePortalPatient(loaded.ctx, loaded.principal);
  if (!authorized.ok) {
    return authorized;
  }
  return {
    ok: true as const,
    ctx: loaded.ctx,
    principal: authorized.principal,
  };
}

export async function requirePatientPortalSession() {
  const loaded = await loadPortalSession();
  if (!loaded.ok) {
    if (loaded.code === "UNAUTHENTICATED") {
      redirect("/patient/login");
    }
    return loaded;
  }
  return loaded;
}

export async function loadPatientAppointmentsPage(input: {
  filter?: string;
  fromLocal?: string;
  toLocal?: string;
  page?: number;
  pageSize?: number;
}) {
  const session = await requirePatientPortalSession();
  if (!session.ok) {
    return session;
  }
  return listPatientAppointments(session.ctx, session.principal, {
    ...input,
    ipAddress: getClientIpFromHeaders(await headers()),
  });
}

export async function loadPatientAppointmentPage(publicId: string) {
  const session = await requirePatientPortalSession();
  if (!session.ok) {
    return session;
  }
  return getPatientAppointmentDetail(
    session.ctx,
    session.principal,
    publicId,
    getClientIpFromHeaders(await headers()),
  );
}

export async function cancelPatientAppointmentAction(input: {
  publicId: string;
  expectedVersion: number;
}): Promise<PatientPortalActionResult> {
  const session = await loadPortalSession();
  if (!session.ok) {
    return { ok: false, message: session.message };
  }
  const result = await cancelAppointment(session.ctx, {
    principal: session.principal,
    ipAddress: getClientIpFromHeaders(await headers()),
    publicId: input.publicId,
    expectedVersion: input.expectedVersion,
  });
  if (!result.ok) {
    return { ok: false, message: result.message };
  }
  return { ok: true, message: result.message, status: result.status, version: result.version };
}

export async function requestPatientRescheduleAction(input: {
  publicId: string;
  expectedVersion: number;
  requestedStart: string;
}): Promise<PatientPortalActionResult> {
  const session = await loadPortalSession();
  if (!session.ok) {
    return { ok: false, message: session.message };
  }
  const result = await requestRescheduleAppointment(session.ctx, {
    principal: session.principal,
    ipAddress: getClientIpFromHeaders(await headers()),
    publicId: input.publicId,
    expectedVersion: input.expectedVersion,
    requestedStart: input.requestedStart,
  });
  if (!result.ok) {
    return { ok: false, message: result.message };
  }
  return { ok: true, message: result.message, status: result.status, version: result.version };
}

export async function loadPatientRescheduleSlotsAction(input: {
  publicId: string;
  dateLocal: string;
}) {
  const session = await loadPortalSession();
  if (!session.ok) {
    return session;
  }
  return listPatientRescheduleSlots(session.ctx, session.principal, {
    publicId: input.publicId,
    dateLocal: input.dateLocal,
    ipAddress: getClientIpFromHeaders(await headers()),
  });
}
