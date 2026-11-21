"use server";

import { headers } from "next/headers";

import { getClientIpFromHeaders } from "@/lib/appointment-abuse";
import { SAFE_MESSAGES } from "@/lib/identity/constants";
import {
  requestPasswordResetEmailOtp,
  resetPasswordWithToken,
  verifyPasswordResetEmailOtp,
} from "@/lib/identity/password-reset";
import { createAppIdentityContext } from "@/lib/identity/runtime";

/**
 * Email-OTP password recovery for patients and psychologists (same flow, same checks).
 * No session is created at any step: after a reset the user signs in normally.
 * The account's role is never taken from the client.
 */
export type RecoveryResult =
  | { ok: true; message: string; resetToken?: string }
  | { ok: false; message: string };

async function ip(): Promise<string> {
  return getClientIpFromHeaders(await headers());
}

/** Step 1 (also used to resend). The answer is identical for known and unknown emails. */
export async function requestRecoveryOtpAction(email: string): Promise<RecoveryResult> {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const result = await requestPasswordResetEmailOtp(identity.ctx, {
    email: String(email ?? ""),
    ip: await ip(),
  });
  return result.ok ? { ok: true, message: result.message } : { ok: false, message: result.message };
}

/** Step 2: verify the emailed code; returns a short-lived single-use reset token. */
export async function verifyRecoveryOtpAction(input: {
  email: string;
  code: string;
}): Promise<RecoveryResult> {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const result = await verifyPasswordResetEmailOtp(identity.ctx, {
    email: String(input.email ?? ""),
    code: String(input.code ?? ""),
    ip: await ip(),
  });
  return result.ok
    ? { ok: true, message: "Code verified.", resetToken: result.resetToken }
    : { ok: false, message: result.message };
}

/** Step 3: set the new password. Revokes all sessions; the user must then sign in again. */
export async function completeRecoveryAction(input: {
  token: string;
  password: string;
  passwordConfirm: string;
}): Promise<RecoveryResult> {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const result = await resetPasswordWithToken(identity.ctx, {
    token: String(input.token ?? ""),
    password: String(input.password ?? ""),
    passwordConfirm: String(input.passwordConfirm ?? ""),
  });
  return result.ok
    ? { ok: true, message: "Your password was updated. Please sign in with your new password." }
    : { ok: false, message: result.message };
}
