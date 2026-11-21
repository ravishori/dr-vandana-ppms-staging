"use server";

import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getClientIpFromHeaders } from "@/lib/appointment-abuse";
import { loginWithPassword, logoutSession } from "@/lib/identity/authentication";
import { SAFE_MESSAGES, type RoleName } from "@/lib/identity/constants";
import {
  clearPracticeSessionCookie,
  readPracticeSessionCookie,
  setPracticeSessionCookie,
} from "@/lib/identity/cookies";
import {
  beginMfaEnrollment,
  confirmMfaEnrollment,
  consumeRecoveryCode,
  verifyMfaChallenge,
} from "@/lib/identity/mfa";
import { changePasswordAuthenticated } from "@/lib/identity/password-change";
import { loadPrincipal } from "@/lib/identity/principal";
import { createAppIdentityContext } from "@/lib/identity/runtime";
import { users } from "@/lib/identity/schema";
import { readSession } from "@/lib/identity/sessions";

export type PracticeAuthResult =
  | {
      ok: true;
      message?: string;
      recoveryCodes?: string[];
      otpauthUri?: string;
      secretBase32?: string;
      channelHint?: "email" | "sms";
      resetToken?: string;
    }
  | { ok: false; message: string };

async function ip(): Promise<string> {
  return getClientIpFromHeaders(await headers());
}

async function userMustChangePassword(
  ctx: Parameters<typeof readSession>[0],
  userId: string,
): Promise<boolean> {
  const [row] = await ctx.db
    .select({ mustChangePassword: users.mustChangePassword })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.mustChangePassword === true;
}

function changePasswordPath(
  role: Extract<RoleName, "PSYCHOLOGIST" | "SUPER_ADMIN">,
): string {
  return role === "PSYCHOLOGIST"
    ? "/psychologist/practice/change-password"
    : "/super-admin/change-password";
}

function postAuthPath(
  role: Extract<RoleName, "PSYCHOLOGIST" | "SUPER_ADMIN">,
): string {
  return role === "PSYCHOLOGIST"
    ? "/psychologist/practice"
    : "/super-admin/signed-in";
}

async function requirePendingMfaSession(role: RoleName) {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false as const, message: SAFE_MESSAGES.notConfigured };
  }
  const token = await readPracticeSessionCookie();
  const session = await readSession(identity.ctx, token);
  if (!session) {
    return { ok: false as const, message: SAFE_MESSAGES.csrfOrSession };
  }
  const principal = await loadPrincipal(identity.ctx, session);
  if (!principal.roles.includes(role)) {
    return { ok: false as const, message: SAFE_MESSAGES.unauthorized };
  }
  if (session.mfaCompleted) {
    return { ok: false as const, message: SAFE_MESSAGES.unauthorized };
  }
  return { ok: true as const, ctx: identity.ctx, session, principal };
}

/**
 * Psychologist sign-in: email and password only (no routine MFA). The role is fixed here and
 * checked against the database by loginWithPassword; the client never supplies it.
 */
export async function practiceLoginAction(input: {
  email: string;
  password: string;
  rememberMe?: boolean;
}): Promise<PracticeAuthResult> {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const result = await loginWithPassword(identity.ctx, {
    email: String(input.email ?? ""),
    password: String(input.password ?? ""),
    rememberMe: input.rememberMe === true,
    previousSessionToken: await readPracticeSessionCookie(),
    ip: await ip(),
    userAgent: (await headers()).get("user-agent") ?? undefined,
    expectedRole: "PSYCHOLOGIST",
  });
  if (!result.ok) {
    return { ok: false, message: result.message };
  }
  await setPracticeSessionCookie(
    identity.ctx,
    result.token,
    result.remembered ? result.absoluteExpiresAt : result.expiresAt,
    result.remembered,
  );
  // With the approved password-only policy no MFA step is needed. If PSYCHOLOGIST_MFA_MODE is
  // switched to `required`, loginWithPassword reports mfaRequired and the preserved TOTP flow
  // (enrolment, verification, recovery codes) takes over unchanged.
  if (result.mfaRequired) {
    redirect(
      result.mfaEnrolled
        ? "/psychologist/practice/mfa"
        : "/psychologist/practice/mfa?enroll=1",
    );
  }
  redirect(
    result.mustChangePassword
      ? "/psychologist/practice/change-password"
      : "/psychologist/practice/appointments",
  );
}

export async function practiceLogoutAction(redirectTo: string): Promise<void> {
  const identity = createAppIdentityContext();
  if (identity.ok) {
    await logoutSession(identity.ctx, await readPracticeSessionCookie());
    await clearPracticeSessionCookie(identity.ctx);
  }
  redirect(redirectTo);
}

export async function startMfaEnrollmentAction(
  role: Extract<RoleName, "PSYCHOLOGIST" | "SUPER_ADMIN">,
): Promise<PracticeAuthResult> {
  const pending = await requirePendingMfaSession(role);
  if (!pending.ok) {
    return pending;
  }
  const result = await beginMfaEnrollment(pending.ctx, {
    userId: pending.session.userId,
  });
  if (!result.ok) {
    return result;
  }
  return {
    ok: true,
    otpauthUri: result.otpauthUri,
    secretBase32: result.secretBase32,
    message: "Add this key to your authenticator app, then enter a code to confirm.",
  };
}

export async function confirmMfaEnrollmentAction(input: {
  role: Extract<RoleName, "PSYCHOLOGIST" | "SUPER_ADMIN">;
  code: string;
}): Promise<PracticeAuthResult> {
  const pending = await requirePendingMfaSession(input.role);
  if (!pending.ok) {
    return pending;
  }
  const result = await confirmMfaEnrollment(pending.ctx, {
    userId: pending.session.userId,
    code: input.code,
  });
  if (!result.ok) {
    return result;
  }
  return {
    ok: true,
    recoveryCodes: result.recoveryCodes,
    message: "Save these recovery codes now. They will not be shown again.",
  };
}

export async function verifyMfaAction(input: {
  role: Extract<RoleName, "PSYCHOLOGIST" | "SUPER_ADMIN">;
  code: string;
  recovery?: boolean;
}): Promise<PracticeAuthResult> {
  const pending = await requirePendingMfaSession(input.role);
  if (!pending.ok) {
    return pending;
  }
  const result = input.recovery
    ? await consumeRecoveryCode(pending.ctx, {
        userId: pending.session.userId,
        sessionId: pending.session.sessionId,
        code: input.code,
        ip: await ip(),
      })
    : await verifyMfaChallenge(pending.ctx, {
        userId: pending.session.userId,
        sessionId: pending.session.sessionId,
        code: input.code,
        ip: await ip(),
      });
  if (!result.ok) {
    return result;
  }
  const mustChange = await userMustChangePassword(
    pending.ctx,
    pending.session.userId,
  );
  if (mustChange) {
    redirect(changePasswordPath(input.role));
  }
  redirect(postAuthPath(input.role));
}

export async function practiceChangePasswordAction(input: {
  role: Extract<RoleName, "PSYCHOLOGIST" | "SUPER_ADMIN">;
  currentPassword: string;
  newPassword: string;
  newPasswordConfirm: string;
}): Promise<PracticeAuthResult> {
  const identity = createAppIdentityContext();
  if (!identity.ok) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const token = await readPracticeSessionCookie();
  const session = await readSession(identity.ctx, token);
  if (!session || !session.mfaCompleted) {
    return { ok: false, message: SAFE_MESSAGES.csrfOrSession };
  }
  const principal = await loadPrincipal(identity.ctx, session);
  if (!principal.roles.includes(input.role)) {
    return { ok: false, message: SAFE_MESSAGES.unauthorized };
  }
  const changed = await changePasswordAuthenticated(identity.ctx, {
    userId: session.userId,
    sessionId: session.sessionId,
    currentPassword: input.currentPassword,
    newPassword: input.newPassword,
    newPasswordConfirm: input.newPasswordConfirm,
    ip: await ip(),
  });
  if (!changed.ok) {
    return changed;
  }
  redirect(postAuthPath(input.role));
}

