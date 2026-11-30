"use server";

import { headers } from "next/headers";

import { getClientIpFromHeaders } from "@/lib/appointment-abuse";
import type { IdentityContext } from "@/lib/identity/context";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import {
  acceptRescheduleAppointment,
  completeAppointment,
  confirmAppointment,
  declineRescheduleAppointment,
  markAppointmentNoShow,
} from "@/lib/appointments/lifecycle";
import { listPracticeCalendar } from "@/lib/appointments/practice-calendar";
import { cancelWithReason, declineWithOptionalReason, rescheduleWithReason } from "@/lib/appointments/practice-operations";
import {
  getPracticeAppointmentDetail,
  listPracticeAppointments,
  listRescheduleSlots,
} from "@/lib/appointments/queries";
import { loadAuthorizedPracticeSession, requireAuthorizedPracticeSession } from "@/lib/practice/session";

export type PracticeActionResult =
  | { ok: true; message: string; status?: string; version?: number; start?: string; end?: string }
  | { ok: false; message: string };

export async function requirePracticeAppointmentsSession() {
  return requireAuthorizedPracticeSession();
}

export async function loadPracticeAppointmentsPage(input: {
  filter?: string;
  fromLocal?: string;
  toLocal?: string;
  page?: number;
}) {
  const session = await requirePracticeAppointmentsSession();
  return listPracticeAppointments(session.ctx, session.principal, input);
}

export async function loadPracticeCalendarPage(input: { view?: string; date?: string }) {
  const session = await requirePracticeAppointmentsSession();
  return listPracticeCalendar(session.ctx, session.principal, input);
}

export async function loadPracticeAppointmentPage(publicId: string) {
  const session = await requirePracticeAppointmentsSession();
  return getPracticeAppointmentDetail(session.ctx, session.principal, publicId);
}

async function mutate(
  run: (
    ctx: IdentityContext,
    principal: AuthorizationPrincipal,
    ip: string,
  ) => Promise<PracticeActionResult>,
): Promise<PracticeActionResult> {
  const loaded = await loadAuthorizedPracticeSession();
  if (!loaded.ok) {
    return { ok: false, message: loaded.message };
  }
  return run(loaded.ctx, loaded.principal, getClientIpFromHeaders(await headers()));
}

export async function confirmAppointmentAction(input: {
  publicId: string;
  expectedVersion: number;
}): Promise<PracticeActionResult> {
  return mutate(async (ctx, principal, ip) => {
    const result = await confirmAppointment(ctx, {
      principal,
      ipAddress: ip,
      publicId: input.publicId,
      expectedVersion: input.expectedVersion,
    });
    if (!result.ok) {
      return { ok: false, message: result.message };
    }
    return {
      ok: true,
      message: result.message,
      status: result.status,
      version: result.version,
    };
  });
}

export async function rejectAppointmentAction(input: {
  publicId: string;
  expectedVersion: number;
  reasonCode?: string;
  reasonNote?: string;
}): Promise<PracticeActionResult> {
  return mutate(async (ctx, principal, ip) => {
    const result = await declineWithOptionalReason(ctx, {
      principal,
      ipAddress: ip,
      publicId: input.publicId,
      expectedVersion: input.expectedVersion,
      reasonCode: input.reasonCode,
      reasonNote: input.reasonNote,
    });
    if (!result.ok) {
      return { ok: false, message: result.message };
    }
    return { ok: true, message: result.message, status: result.status, version: result.version };
  });
}

export async function cancelAppointmentAction(input: {
  publicId: string;
  expectedVersion: number;
  reasonCode?: string;
  reasonNote?: string;
}): Promise<PracticeActionResult> {
  return mutate(async (ctx, principal, ip) => {
    const result = await cancelWithReason(ctx, {
      principal,
      ipAddress: ip,
      publicId: input.publicId,
      expectedVersion: input.expectedVersion,
      reasonCode: input.reasonCode,
      reasonNote: input.reasonNote,
    });
    if (!result.ok) {
      return { ok: false, message: result.message };
    }
    return { ok: true, message: result.message, status: result.status, version: result.version };
  });
}

export async function completeAppointmentAction(input: {
  publicId: string;
  expectedVersion: number;
}): Promise<PracticeActionResult> {
  return mutate(async (ctx, principal, ip) => {
    const result = await completeAppointment(ctx, {
      principal,
      ipAddress: ip,
      publicId: input.publicId,
      expectedVersion: input.expectedVersion,
    });
    if (!result.ok) {
      return { ok: false, message: result.message };
    }
    return { ok: true, message: result.message, status: result.status, version: result.version };
  });
}

export async function markNoShowAction(input: {
  publicId: string;
  expectedVersion: number;
}): Promise<PracticeActionResult> {
  return mutate(async (ctx, principal, ip) => {
    const result = await markAppointmentNoShow(ctx, {
      principal,
      ipAddress: ip,
      publicId: input.publicId,
      expectedVersion: input.expectedVersion,
    });
    if (!result.ok) {
      return { ok: false, message: result.message };
    }
    return { ok: true, message: result.message, status: result.status, version: result.version };
  });
}

export async function rescheduleAppointmentAction(input: {
  publicId: string;
  expectedVersion: number;
  requestedStart: string;
  reasonCode?: string;
  reasonNote?: string;
}): Promise<PracticeActionResult> {
  return mutate(async (ctx, principal, ip) => {
    const result = await rescheduleWithReason(ctx, {
      principal,
      ipAddress: ip,
      publicId: input.publicId,
      expectedVersion: input.expectedVersion,
      requestedStart: input.requestedStart,
      reasonCode: input.reasonCode,
      reasonNote: input.reasonNote,
    });
    if (!result.ok) {
      return { ok: false, message: result.message };
    }
    return {
      ok: true,
      message: result.message,
      status: result.status,
      version: result.version,
      start: result.start,
      end: result.end,
    };
  });
}

export async function loadRescheduleSlotsAction(input: {
  publicId: string;
  dateLocal: string;
}) {
  const loaded = await loadAuthorizedPracticeSession();
  if (!loaded.ok) {
    return { ok: false as const, message: loaded.message };
  }
  return listRescheduleSlots(loaded.ctx, loaded.principal, input);
}

export async function acceptRescheduleAppointmentAction(input: {
  publicId: string;
  expectedVersion: number;
}): Promise<PracticeActionResult> {
  return mutate(async (ctx, principal, ip) => {
    const result = await acceptRescheduleAppointment(ctx, {
      principal,
      ipAddress: ip,
      publicId: input.publicId,
      expectedVersion: input.expectedVersion,
    });
    if (!result.ok) {
      return { ok: false, message: result.message };
    }
    return {
      ok: true,
      message: result.message,
      status: result.status,
      version: result.version,
      start: result.start,
      end: result.end,
    };
  });
}

export async function declineRescheduleAppointmentAction(input: {
  publicId: string;
  expectedVersion: number;
}): Promise<PracticeActionResult> {
  return mutate(async (ctx, principal, ip) => {
    const result = await declineRescheduleAppointment(ctx, {
      principal,
      ipAddress: ip,
      publicId: input.publicId,
      expectedVersion: input.expectedVersion,
    });
    if (!result.ok) {
      return { ok: false, message: result.message };
    }
    return { ok: true, message: result.message, status: result.status, version: result.version };
  });
}
