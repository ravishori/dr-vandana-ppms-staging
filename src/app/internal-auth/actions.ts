"use server";

import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getClientIpFromHeaders } from "@/lib/appointment-abuse";
import {
  loginWithPassword,
  logoutSession,
} from "@/lib/identity/authentication";
import { SAFE_MESSAGES } from "@/lib/identity/constants";
import {
  clearSessionCookie,
  readSessionCookie,
  setSessionCookie,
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
import {
  changePasswordPath,
  homePath,
  isPortalId,
  loginPath,
  mfaPath,
  PORTALS,
  type PortalId,
} from "@/lib/internal/portals";

export type InternalAuthResult =
  | {
      ok: true;
      message?: string;
      recoveryCodes?: string[];
      otpauthUri?: string;
      secretBase32?: string;
    }
  | { ok: false; message: string };

const ip = async () => getClientIpFromHeaders(await headers());
const refuse = (): InternalAuthResult => ({
  ok: false,
  message: SAFE_MESSAGES.unauthorized,
});

async function pendingMfa(portal: PortalId) {
  const identity = createAppIdentityContext();
  if (!identity.ok)
    return { ok: false as const, message: SAFE_MESSAGES.notConfigured };
  const session = await readSession(
    identity.ctx,
    await readSessionCookie(PORTALS[portal].cookie),
  );
  if (!session)
    return { ok: false as const, message: SAFE_MESSAGES.csrfOrSession };
  const principal = await loadPrincipal(identity.ctx, session);
  if (!principal.roles.includes(PORTALS[portal].role) || session.mfaCompleted)
    return { ok: false as const, message: SAFE_MESSAGES.unauthorized };
  return { ok: true as const, ctx: identity.ctx, session };
}

/** Sign-in. The role comes from the portal, never from the form; there is no "remember me" and no self-registration. */
export async function internalLoginAction(
  portal: string,
  input: { email: string; password: string },
): Promise<InternalAuthResult> {
  if (!isPortalId(portal)) return refuse();
  const identity = createAppIdentityContext();
  if (!identity.ok) return { ok: false, message: SAFE_MESSAGES.notConfigured };
  const config = PORTALS[portal];
  const result = await loginWithPassword(identity.ctx, {
    email: String(input.email ?? ""),
    password: String(input.password ?? ""),
    rememberMe: false,
    previousSessionToken: await readSessionCookie(config.cookie),
    ip: await ip(),
    userAgent: (await headers()).get("user-agent") ?? undefined,
    expectedRole: config.role,
  });
  if (!result.ok) return { ok: false, message: result.message };
  await setSessionCookie(
    identity.ctx,
    config.cookie,
    result.token,
    result.expiresAt,
    false,
  );
  // MFA is mandatory for every internal role (isMfaRequiredForRole), so a new session always starts at the MFA step.
  if (result.mfaRequired) redirect(mfaPath(portal, !result.mfaEnrolled));
  redirect(
    result.mustChangePassword ? changePasswordPath(portal) : homePath(portal),
  );
}

export async function internalLogoutAction(portal: string): Promise<void> {
  if (!isPortalId(portal)) redirect("/");
  const identity = createAppIdentityContext();
  if (identity.ok) {
    await logoutSession(
      identity.ctx,
      await readSessionCookie(PORTALS[portal].cookie),
    );
    await clearSessionCookie(identity.ctx, PORTALS[portal].cookie);
  }
  redirect(loginPath(portal));
}

export async function internalStartMfaEnrollmentAction(
  portal: string,
): Promise<InternalAuthResult> {
  if (!isPortalId(portal)) return refuse();
  const pending = await pendingMfa(portal);
  if (!pending.ok) return pending;
  const result = await beginMfaEnrollment(pending.ctx, {
    userId: pending.session.userId,
  });
  if (!result.ok) return result;
  return {
    ok: true,
    otpauthUri: result.otpauthUri,
    secretBase32: result.secretBase32,
    message:
      "Add this key to your authenticator app, then enter a code to confirm.",
  };
}

export async function internalConfirmMfaEnrollmentAction(
  portal: string,
  code: string,
): Promise<InternalAuthResult> {
  if (!isPortalId(portal)) return refuse();
  const pending = await pendingMfa(portal);
  if (!pending.ok) return pending;
  const result = await confirmMfaEnrollment(pending.ctx, {
    userId: pending.session.userId,
    code: String(code ?? ""),
  });
  if (!result.ok) return result;
  return {
    ok: true,
    recoveryCodes: result.recoveryCodes,
    message: "Save these recovery codes now. They will not be shown again.",
  };
}

export async function internalVerifyMfaAction(
  portal: string,
  input: { code: string; recovery?: boolean },
): Promise<InternalAuthResult> {
  if (!isPortalId(portal)) return refuse();
  const pending = await pendingMfa(portal);
  if (!pending.ok) return pending;
  const args = {
    userId: pending.session.userId,
    sessionId: pending.session.sessionId,
    code: String(input.code ?? ""),
    ip: await ip(),
  };
  const result = input.recovery
    ? await consumeRecoveryCode(pending.ctx, args)
    : await verifyMfaChallenge(pending.ctx, args);
  if (!result.ok) return result;
  const [row] = await pending.ctx.db
    .select({ must: users.mustChangePassword })
    .from(users)
    .where(eq(users.id, pending.session.userId))
    .limit(1);
  redirect(row?.must ? changePasswordPath(portal) : homePath(portal));
}

export async function internalChangePasswordAction(
  portal: string,
  input: {
    currentPassword: string;
    newPassword: string;
    newPasswordConfirm: string;
  },
): Promise<InternalAuthResult> {
  if (!isPortalId(portal)) return refuse();
  const identity = createAppIdentityContext();
  if (!identity.ok) return { ok: false, message: SAFE_MESSAGES.notConfigured };
  const session = await readSession(
    identity.ctx,
    await readSessionCookie(PORTALS[portal].cookie),
  );
  if (!session || !session.mfaCompleted)
    return { ok: false, message: SAFE_MESSAGES.csrfOrSession };
  const principal = await loadPrincipal(identity.ctx, session);
  if (!principal.roles.includes(PORTALS[portal].role)) return refuse();
  const changed = await changePasswordAuthenticated(identity.ctx, {
    userId: session.userId,
    sessionId: session.sessionId,
    currentPassword: String(input.currentPassword ?? ""),
    newPassword: String(input.newPassword ?? ""),
    newPasswordConfirm: String(input.newPasswordConfirm ?? ""),
    ip: await ip(),
  });
  if (!changed.ok) return changed;
  redirect(homePath(portal));
}
