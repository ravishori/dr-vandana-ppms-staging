import { eq } from "drizzle-orm";

import { appendAuditLog, recordSecurityEvent } from "@/lib/identity/audit";
import { authorizationService } from "@/lib/identity/authorization";
import { isMfaRequiredForRole } from "@/config/runtime-environment";
import {
  INTERNAL_ROLES,
  SAFE_MESSAGES,
  type RoleName,
} from "@/lib/identity/constants";
import type { IdentityContext } from "@/lib/identity/context";
import { hashWithSecret } from "@/lib/identity/crypto";
import {
  isValidEmail,
  normalizeEmail,
  normalizeMobile,
} from "@/lib/identity/normalize";
import { loadPrincipal, userHasRole } from "@/lib/identity/principal";
import { IDENTITY_RATE_LIMITS } from "@/lib/identity/rate-limit";
import { mfaCredentials, roles, userRoles, users } from "@/lib/identity/schema";
import {
  createSession,
  readSession,
  revokeAllUserSessions,
  revokeSession,
  touchLastLogin,
} from "@/lib/identity/sessions";
import { verifyPassword } from "@/lib/identity/password-hash";

export type LoginResult =
  | {
      ok: true;
      token: string;
      sessionId: string;
      mfaRequired: boolean;
      mfaEnrolled: boolean;
      mustChangePassword: boolean;
      expiresAt: Date;
      /** True when a Remember Me session was created (persistent cookie). */
      remembered: boolean;
      /** Cookie lifetime for a Remember Me session. */
      absoluteExpiresAt: Date;
    }
  | {
      ok: false;
      code: "INVALID" | "RATE_LIMITED" | "NOT_CONFIGURED";
      message: string;
    };

async function loadUserRoles(
  ctx: IdentityContext,
  userId: string,
): Promise<RoleName[]> {
  const rows = await ctx.db
    .select({ name: roles.name })
    .from(userRoles)
    .innerJoin(roles, eq(userRoles.roleId, roles.id))
    .where(eq(userRoles.userId, userId));
  return rows.map((row) => row.name as RoleName);
}

export async function loginWithPassword(
  ctx: IdentityContext,
  input: {
    email: string;
    password: string;
    ip: string;
    userAgent?: string;
    expectedRole?: RoleName;
    /** Remember Me: longer, role-specific session policy. Ignored for SUPER_ADMIN. */
    rememberMe?: boolean;
    /** Token of any session already held by this browser; it is revoked on success (rotation). */
    previousSessionToken?: string;
  },
): Promise<LoginResult> {
  if (!ctx.config.sessionSecret) {
    return {
      ok: false,
      code: "NOT_CONFIGURED",
      message: SAFE_MESSAGES.notConfigured,
    };
  }

  const identifier = input.email.trim();
  const ipLimit = await ctx.rateLimit.consume(
    `login-ip:${input.ip}`,
    IDENTITY_RATE_LIMITS.loginIp.max,
    IDENTITY_RATE_LIMITS.loginIp.windowMs,
  );
  const accountLimit = await ctx.rateLimit.consume(
    `login-email:${identifier.toLowerCase()}`,
    IDENTITY_RATE_LIMITS.loginAccount.max,
    IDENTITY_RATE_LIMITS.loginAccount.windowMs,
  );
  if (!ipLimit.allowed || !accountLimit.allowed) {
    await recordSecurityEvent(ctx, {
      eventType: "LOGIN_FAILURE",
      ipHash: hashWithSecret("ip", input.ip, ctx.config.sessionSecret),
      metadata: { reason: "rate_limited" },
    });
    return {
      ok: false,
      code: "RATE_LIMITED",
      message: SAFE_MESSAGES.rateLimited,
    };
  }

  const emailNormalized = isValidEmail(identifier)
    ? normalizeEmail(identifier)
    : null;
  const mobileNormalized = emailNormalized ? null : normalizeMobile(identifier);
  if (!emailNormalized && !mobileNormalized) {
    return {
      ok: false,
      code: "INVALID",
      message: SAFE_MESSAGES.genericAuthFailure,
    };
  }

  const [user] = await ctx.db
    .select()
    .from(users)
    .where(
      emailNormalized
        ? eq(users.emailNormalized, emailNormalized)
        : eq(users.mobileNormalized, mobileNormalized as string),
    )
    .limit(1);

  const passwordOk =
    user !== undefined &&
    (await verifyPassword(input.password, user.passwordHash));

  if (!user || !passwordOk) {
    await recordSecurityEvent(ctx, {
      userId: user?.id,
      eventType: "LOGIN_FAILURE",
      ipHash: hashWithSecret("ip", input.ip, ctx.config.sessionSecret),
      metadata: { reason: "invalid_credentials" },
    });
    return {
      ok: false,
      code: "INVALID",
      message: SAFE_MESSAGES.genericAuthFailure,
    };
  }

  if (user.status === "SUSPENDED" || user.status === "DISABLED") {
    await recordSecurityEvent(ctx, {
      userId: user.id,
      eventType: "LOGIN_FAILURE",
      metadata: { reason: "disabled" },
    });
    // External response is generic; internal audit retains the real reason.
    return {
      ok: false,
      code: "INVALID",
      message: SAFE_MESSAGES.genericAuthFailure,
    };
  }

  if (user.status !== "ACTIVE") {
    await recordSecurityEvent(ctx, {
      userId: user.id,
      eventType: "LOGIN_FAILURE",
      metadata: { reason: "unverified" },
    });
    return {
      ok: false,
      code: "INVALID",
      message: SAFE_MESSAGES.genericAuthFailure,
    };
  }

  const roleList = await loadUserRoles(ctx, user.id);
  if (
    roleList.includes("PATIENT") &&
    (!user.emailVerifiedAt || !user.mobileVerifiedAt)
  ) {
    await recordSecurityEvent(ctx, {
      userId: user.id,
      eventType: "LOGIN_FAILURE",
      metadata: { reason: "unverified" },
    });
    return {
      ok: false,
      code: "INVALID",
      message: SAFE_MESSAGES.genericAuthFailure,
    };
  }
  if (input.expectedRole && !roleList.includes(input.expectedRole)) {
    await recordSecurityEvent(ctx, {
      userId: user.id,
      eventType: "LOGIN_FAILURE",
      metadata: { reason: "role_mismatch" },
    });
    return {
      ok: false,
      code: "INVALID",
      message: SAFE_MESSAGES.genericAuthFailure,
    };
  }

  const mfaRequired = roleList.some((role) => isMfaRequiredForRole(role));
  const [mfa] = await ctx.db
    .select()
    .from(mfaCredentials)
    .where(eq(mfaCredentials.userId, user.id))
    .limit(1);
  const mfaEnrolled = Boolean(mfa?.enrolledAt);

  const session = await createSession(ctx, {
    userId: user.id,
    roles: roleList,
    ip: input.ip,
    userAgent: input.userAgent,
    mfaCompleted: !mfaRequired,
    passwordOnly: !mfaRequired && roleList.includes("PSYCHOLOGIST"),
    remember:
      input.rememberMe === true &&
      !roleList.some((role) =>
        (INTERNAL_ROLES as readonly string[]).includes(role),
      ),
  });
  // Rotation: a login never reuses an existing session identifier.
  if (input.previousSessionToken) {
    const previous = await readSession(ctx, input.previousSessionToken);
    if (previous && previous.sessionId !== session.sessionId) {
      await revokeSession(ctx, previous.sessionId, previous.userId);
    }
  }
  await touchLastLogin(ctx, user.id);
  await recordSecurityEvent(ctx, {
    userId: user.id,
    eventType: "LOGIN_SUCCESS",
    ipHash: hashWithSecret("ip", input.ip, ctx.config.sessionSecret),
    metadata: { mfaRequired },
  });
  await appendAuditLog(ctx, {
    actorUserId: user.id,
    action: "LOGIN",
    targetType: "user",
    targetId: user.id,
    result: "SUCCESS",
  });

  return {
    ok: true,
    token: session.token,
    sessionId: session.sessionId,
    mfaRequired,
    mfaEnrolled,
    mustChangePassword: user.mustChangePassword === true,
    expiresAt: session.expiresAt,
    remembered:
      input.rememberMe === true &&
      !roleList.some((role) =>
        (INTERNAL_ROLES as readonly string[]).includes(role),
      ),
    absoluteExpiresAt: session.absoluteExpiresAt,
  };
}

export async function logoutSession(
  ctx: IdentityContext,
  token: string | undefined,
): Promise<void> {
  const session = await readSession(ctx, token);
  if (!session) {
    return;
  }
  await revokeSession(ctx, session.sessionId, session.userId);
  await recordSecurityEvent(ctx, {
    userId: session.userId,
    eventType: "LOGOUT",
  });
}

export async function assertPatientOwnsPatientProfile(
  ctx: IdentityContext,
  token: string | undefined,
  patientProfileId: string,
) {
  const session = await readSession(ctx, token);
  if (!session) {
    return { allowed: false as const, reason: "unauthenticated" as const };
  }
  const principal = await loadPrincipal(ctx, session);
  return authorizationService.canAccess(principal, {
    resourceType: "patient_profile",
    resourceId: patientProfileId,
  });
}

export async function userIsRole(
  ctx: IdentityContext,
  userId: string,
  role: RoleName,
): Promise<boolean> {
  return userHasRole(ctx, userId, role);
}

export { revokeAllUserSessions };
