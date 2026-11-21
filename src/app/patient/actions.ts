"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getClientIpFromHeaders } from "@/lib/appointment-abuse";
import { SAFE_MESSAGES } from "@/lib/identity/constants";
import {
  clearPatientSessionCookie,
  readPatientSessionCookie,
  setPatientSessionCookie,
} from "@/lib/identity/cookies";
import { createAppIdentityContext, isRegistrationAvailable } from "@/lib/identity/runtime";
import { loginWithPassword, logoutSession } from "@/lib/identity/authentication";
import { registerPatient } from "@/lib/identity/registration";
import {
  resendEmailVerification,
  requestPhoneOtpForPendingUser,
  verifyEmailToken,
  verifyPhoneOtpAndActivate,
} from "@/lib/identity/verification";
import { logStructured } from "@/lib/observability/logger";

export type IdentityActionResult =
  | { ok: true; message?: string }
  | { ok: false; message: string; fieldErrors?: Record<string, string> };

async function clientIp(): Promise<string> {
  return getClientIpFromHeaders(await headers());
}

export async function registerPatientAction(input: {
  displayName: string;
  email: string;
  mobile: string;
  password: string;
  passwordConfirm: string;
  acceptedTerms: boolean;
}): Promise<IdentityActionResult> {
  if (!isRegistrationAvailable()) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const result = await registerPatient(identity.ctx, {
    ...input,
    ip: await clientIp(),
  });
  if (!result.ok) {
    return {
      ok: false,
      message: result.message,
      fieldErrors: result.fieldErrors,
    };
  }
  return {
    ok: true,
    message: "If we can create this account, we will send a verification email.",
  };
}

export async function verifyEmailAction(token: string): Promise<IdentityActionResult> {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const result = await verifyEmailToken(identity.ctx, token);
  if (!result.ok) {
    return { ok: false, message: result.message };
  }
  return { ok: true, message: "Your email is verified. Please verify your mobile number next." };
}

export async function resendEmailAction(email: string): Promise<IdentityActionResult> {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const result = await resendEmailVerification(identity.ctx, {
    email,
    ip: await clientIp(),
  });
  if (!result.ok) {
    return { ok: false, message: result.message };
  }
  return { ok: true, message: result.message };
}

export async function sendPhoneOtpAction(email: string): Promise<IdentityActionResult> {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const result = await requestPhoneOtpForPendingUser(identity.ctx, {
    email,
    ip: await clientIp(),
  });
  if (!result.ok) {
    return { ok: false, message: result.message };
  }
  return { ok: true, message: result.message };
}

export async function verifyPhoneAction(input: {
  email: string;
  code: string;
}): Promise<IdentityActionResult> {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const result = await verifyPhoneOtpAndActivate(identity.ctx, {
    ...input,
    ip: await clientIp(),
  });
  if (!result.ok) {
    return { ok: false, message: result.message };
  }
  return { ok: true, message: "Your account is ready. You can sign in now." };
}

/**
 * Patient sign-in. The role is fixed here and verified against the database; the client
 * cannot choose it. No MFA or login OTP: email and password only.
 */
export async function patientLoginAction(input: {
  email: string;
  password: string;
  rememberMe?: boolean;
}): Promise<IdentityActionResult> {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const result = await loginWithPassword(identity.ctx, {
    email: String(input.email ?? ""),
    password: String(input.password ?? ""),
    rememberMe: input.rememberMe === true,
    previousSessionToken: await readPatientSessionCookie(),
    ip: await clientIp(),
    userAgent: (await headers()).get("user-agent") ?? undefined,
    expectedRole: "PATIENT",
  });
  if (!result.ok) {
    return { ok: false, message: result.message };
  }
  await setPatientSessionCookie(
    identity.ctx,
    result.token,
    result.remembered ? result.absoluteExpiresAt : result.expiresAt,
    result.remembered,
  );
  redirect("/patient/account");
}

export async function patientLogoutAction(): Promise<void> {
  const identity = createAppIdentityContext();
  if (identity.ok) {
    const token = await readPatientSessionCookie();
    await logoutSession(identity.ctx, token);
    await clearPatientSessionCookie(identity.ctx);
  }
  redirect("/patient/login");
}

export async function logIdentityPageError(operation: string): Promise<void> {
  logStructured("WARNING", { operation, errorType: "identity_page" });
}
