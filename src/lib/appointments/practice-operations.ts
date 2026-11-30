import { OPERATIONAL_CANCEL_REASON_CODES } from "@/lib/appointments/constants";
import {
  cancelAppointment,
  rejectAppointment,
  rescheduleAppointment,
  type LifecycleResult,
} from "@/lib/appointments/lifecycle";
import type { AuthorizationPrincipal } from "@/lib/identity/authorization";
import type { IdentityContext } from "@/lib/identity/context";

/**
 * Practice-side operations that need a reason. They add ONE rule on top of the existing lifecycle service and delegate
 * everything else to it unchanged (authorization, version check, locking, slot validation, double-booking protection,
 * history, audit, notifications):
 *
 *   - a psychologist must give a reason code to CANCEL or RESCHEDULE an appointment (declining a request may give one);
 *   - the optional note is short, plain text, stored by the lifecycle service in the appointment history.
 *
 * The practice portal's server actions call these functions only. The lifecycle service itself stays permissive for its
 * other callers (patient cancellation, automated tests).
 */
export { PRACTICE_REASON_LABELS } from "@/lib/appointments/practice-reasons";

export const REASON_REQUIRED_MESSAGE = "Please choose a reason.";

export type PracticeOperationInput = {
  principal: AuthorizationPrincipal | null;
  ipAddress?: string | null;
  publicId: string;
  expectedVersion: number;
  reasonCode?: string | null;
  reasonNote?: string | null;
};

const failure = (message: string): LifecycleResult => ({ ok: false, code: "VALIDATION", message }) as LifecycleResult;

function validReason(code: string | null | undefined): boolean {
  return (OPERATIONAL_CANCEL_REASON_CODES as readonly string[]).includes(code ?? "");
}

export async function cancelWithReason(ctx: IdentityContext, input: PracticeOperationInput): Promise<LifecycleResult> {
  if (!validReason(input.reasonCode)) return failure(REASON_REQUIRED_MESSAGE);
  return cancelAppointment(ctx, { ...input, ipAddress: input.ipAddress ?? undefined } as Parameters<typeof cancelAppointment>[1]);
}

export async function rescheduleWithReason(
  ctx: IdentityContext,
  input: PracticeOperationInput & { requestedStart: string },
): Promise<LifecycleResult> {
  if (!validReason(input.reasonCode)) return failure(REASON_REQUIRED_MESSAGE);
  return rescheduleAppointment(ctx, { ...input, ipAddress: input.ipAddress ?? undefined } as Parameters<typeof rescheduleAppointment>[1]);
}

export async function declineWithOptionalReason(ctx: IdentityContext, input: PracticeOperationInput): Promise<LifecycleResult> {
  const reasonCode = input.reasonCode && validReason(input.reasonCode) ? input.reasonCode : null;
  return rejectAppointment(ctx, { ...input, reasonCode, ipAddress: input.ipAddress ?? undefined } as Parameters<typeof rejectAppointment>[1]);
}
