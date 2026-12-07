import { eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";

import {
  authorizationService,
  type AuthorizationPrincipal,
} from "@/lib/identity/authorization";
import type { PermissionName } from "@/lib/identity/constants";
import type { IdentityContext } from "@/lib/identity/context";
import { readSessionCookie } from "@/lib/identity/cookies";
import { loadPrincipal } from "@/lib/identity/principal";
import { createAppIdentityContext } from "@/lib/identity/runtime";
import { users } from "@/lib/identity/schema";
import { readSession } from "@/lib/identity/sessions";
import {
  changePasswordPath,
  loginPath,
  mfaPath,
  PORTALS,
  type PortalId,
} from "@/lib/internal/portals";

export type InternalSession =
  | {
      ok: true;
      ctx: IdentityContext;
      principal: AuthorizationPrincipal;
      portal: PortalId;
    }
  | {
      ok: false;
      reason:
        "not_signed_in" | "mfa_pending" | "must_change_password" | "forbidden";
      message: string;
    };

/**
 * Authoritative gate for the internal portals (Server Actions and pages). Cookie presence is never enough: it validates the
 * database session, that the account is ACTIVE, that the principal holds the portal's role, that MFA was completed (mandatory
 * for every internal role), that a forced password change was done, and finally the requested permission.
 */
export async function loadInternalSession(
  portal: PortalId,
  permission?: PermissionName,
): Promise<InternalSession> {
  const identity = createAppIdentityContext();
  if (!identity.ok)
    return {
      ok: false,
      reason: "not_signed_in",
      message: "Please sign in to continue.",
    };
  const config = PORTALS[portal];
  const session = await readSession(
    identity.ctx,
    await readSessionCookie(config.cookie),
  );
  if (!session)
    return {
      ok: false,
      reason: "not_signed_in",
      message: "Please sign in to continue.",
    };
  const principal = await loadPrincipal(identity.ctx, session);
  if (!principal.roles.includes(config.role))
    return {
      ok: false,
      reason: "not_signed_in",
      message: "Please sign in to continue.",
    };
  const [row] = await identity.ctx.db
    .select({
      status: users.status,
      mustChangePassword: users.mustChangePassword,
    })
    .from(users)
    .where(eq(users.id, session.userId))
    .limit(1);
  if (!row || row.status !== "ACTIVE")
    return {
      ok: false,
      reason: "not_signed_in",
      message: "Please sign in to continue.",
    };
  if (!session.mfaCompleted)
    return {
      ok: false,
      reason: "mfa_pending",
      message: "Complete 2-step verification to continue.",
    };
  if (row.mustChangePassword)
    return {
      ok: false,
      reason: "must_change_password",
      message: "Change your password to continue.",
    };
  const access = authorizationService.canAccess(principal, {
    roles: [config.role],
    ...(permission ? { permission } : {}),
  });
  if (!access.allowed)
    return {
      ok: false,
      reason: "forbidden",
      message: "You do not have access to that.",
    };
  return { ok: true, ctx: identity.ctx, principal, portal };
}

/** For pages: redirects to the right step, or answers 404 when the account may not see the page (existence is not revealed). */
export async function requireInternalSession(
  portal: PortalId,
  permission?: PermissionName,
) {
  const result = await loadInternalSession(portal, permission);
  if (result.ok) return result;
  if (result.reason === "not_signed_in") redirect(loginPath(portal));
  if (result.reason === "mfa_pending") redirect(mfaPath(portal));
  if (result.reason === "must_change_password")
    redirect(changePasswordPath(portal));
  notFound();
}

/** For the intermediate pages (MFA, password change): same checks as the actions, without requiring completed MFA. */
export async function requireInternalAuthStage(
  portal: PortalId,
  stage: "mfa" | "password",
) {
  const identity = createAppIdentityContext();
  if (!identity.ok) redirect(loginPath(portal));
  const config = PORTALS[portal];
  const session = await readSession(
    identity.ctx,
    await readSessionCookie(config.cookie),
  );
  if (!session) redirect(loginPath(portal));
  const principal = await loadPrincipal(identity.ctx, session);
  if (!principal.roles.includes(config.role)) redirect(loginPath(portal));
  if (stage === "mfa" && session.mfaCompleted) redirect(config.base);
  if (stage === "password" && !session.mfaCompleted) redirect(mfaPath(portal));
}
