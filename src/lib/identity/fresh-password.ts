import { timingSafeEqual } from "node:crypto";

import { eq } from "drizzle-orm";

import { recordSecurityEvent } from "@/lib/identity/audit";
import { SAFE_MESSAGES } from "@/lib/identity/constants";
import type { IdentityContext } from "@/lib/identity/context";
import { generateOpaqueToken, hashWithSecret } from "@/lib/identity/crypto";
import { verifyPassword } from "@/lib/identity/password-hash";
import { IDENTITY_RATE_LIMITS } from "@/lib/identity/rate-limit";
import { users } from "@/lib/identity/schema";

/**
 * Operations that need a fresh password verification (owner-approved list). Routine appointment
 * management and normal dashboard access are deliberately NOT on it.
 *
 * `implemented` is true only where the operation exists in the application today. Adding
 * enforcement for the others is part of building those features; do not build them here.
 * Verification never replaces RBAC, role validation or patient-ownership checks: callers must
 * still authorise the operation itself.
 */
export const SENSITIVE_OPERATIONS = {
  CHANGE_PASSWORD: { implemented: true },
  CHANGE_EMAIL: { implemented: false },
  MANAGE_SESSIONS: { implemented: false },
  EXPORT_ACCOUNT_DATA: { implemented: false },
  DEACTIVATE_ACCOUNT: { implemented: false },
  /** Future; also needs separate clinical authorisation and the clinical lock to be lifted. */
  EXPORT_CLINICAL_RECORDS: { implemented: false },
} as const;
export type SensitiveOperation = keyof typeof SENSITIVE_OPERATIONS;
export const SENSITIVE_OPERATION_NAMES = Object.keys(SENSITIVE_OPERATIONS) as SensitiveOperation[];
/** @deprecated kept for existing imports. */
export type SensitivePsychologistOperation = SensitiveOperation;
export const SENSITIVE_PSYCHOLOGIST_OPERATIONS = SENSITIVE_OPERATION_NAMES;

/** A verification is good for one action, for this long. */
export const FRESH_PASSWORD_GRANT_TTL_MS = 5 * 60 * 1000;

export type FreshPasswordResult = { ok: true } | { ok: false; message: string };

/**
 * Verifies the password the user has just typed against their stored scrypt hash.
 * Stateless by design: the password must accompany every sensitive request, so there is no
 * "recently confirmed" flag to steal or replay. Rate limited per account and per IP; failures
 * and successes are recorded without the password.
 */
export async function confirmFreshPassword(
  ctx: IdentityContext,
  input: {
    userId: string;
    password: string;
    ip: string;
    operation: SensitiveOperation;
  },
): Promise<FreshPasswordResult> {
  if (!ctx.config.sessionSecret) {
    return { ok: false, message: SAFE_MESSAGES.notConfigured };
  }
  const ipLimit = await ctx.rateLimit.consume(
    `fresh-password-ip:${input.ip}`,
    IDENTITY_RATE_LIMITS.passwordChangeIp.max,
    IDENTITY_RATE_LIMITS.passwordChangeIp.windowMs,
  );
  const accountLimit = await ctx.rateLimit.consume(
    `fresh-password-account:${input.userId}`,
    IDENTITY_RATE_LIMITS.passwordChangeAccount.max,
    IDENTITY_RATE_LIMITS.passwordChangeAccount.windowMs,
  );
  if (!ipLimit.allowed || !accountLimit.allowed) {
    return { ok: false, message: SAFE_MESSAGES.rateLimited };
  }
  const [user] = await ctx.db
    .select({ passwordHash: users.passwordHash, status: users.status })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);
  const valid =
    user !== undefined &&
    user.status === "ACTIVE" &&
    input.password.length > 0 &&
    (await verifyPassword(input.password, user.passwordHash));
  await recordSecurityEvent(ctx, {
    userId: input.userId,
    eventType: valid ? "SENSITIVE_OPERATION_CONFIRMED" : "SENSITIVE_OPERATION_REJECTED",
    ipHash: hashWithSecret("ip", input.ip, ctx.config.sessionSecret),
    metadata: { operation: input.operation },
  });
  return valid
    ? { ok: true }
    : { ok: false, message: "Your password was not correct. Please try again." };
}

export type FreshPasswordGrantResult =
  | { ok: true; grant: string; expiresAt: Date }
  | { ok: false; message: string };

function sign(ctx: IdentityContext, payload: string): string {
  return hashWithSecret("fresh-password-grant", payload, ctx.config.sessionSecret as string);
}

/**
 * Verifies the password and returns a short-lived grant bound to this user, this session and
 * this one operation. The grant is signed, expires after FRESH_PASSWORD_GRANT_TTL_MS and can be
 * consumed once. It carries no authority by itself: the operation must still pass RBAC.
 */
export async function issueFreshPasswordGrant(
  ctx: IdentityContext,
  input: {
    userId: string;
    sessionId: string;
    password: string;
    ip: string;
    operation: SensitiveOperation;
  },
): Promise<FreshPasswordGrantResult> {
  if (!(input.operation in SENSITIVE_OPERATIONS)) {
    return { ok: false, message: SAFE_MESSAGES.unauthorized };
  }
  const confirmed = await confirmFreshPassword(ctx, input);
  if (!confirmed.ok) {
    return confirmed;
  }
  const expiresAt = new Date(ctx.now().getTime() + FRESH_PASSWORD_GRANT_TTL_MS);
  const body = Buffer.from(
    JSON.stringify({
      u: input.userId,
      s: input.sessionId,
      o: input.operation,
      e: expiresAt.getTime(),
      n: generateOpaqueToken(16),
    }),
  ).toString("base64url");
  return { ok: true, grant: `${body}.${sign(ctx, body)}`, expiresAt };
}

/**
 * Consumes a grant for exactly the operation, user and session it was issued for.
 * Rejects tampering, another operation/user/session, expiry and replay (single use).
 */
export async function consumeFreshPasswordGrant(
  ctx: IdentityContext,
  input: {
    grant: string;
    userId: string;
    sessionId: string;
    operation: SensitiveOperation;
  },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const reject = { ok: false as const, message: "Please confirm your password again." };
  if (!ctx.config.sessionSecret || typeof input.grant !== "string") {
    return reject;
  }
  const [body, signature, ...rest] = input.grant.split(".");
  if (!body || !signature || rest.length > 0) {
    return reject;
  }
  const expected = Buffer.from(sign(ctx, body));
  const presented = Buffer.from(signature);
  if (expected.length !== presented.length || !timingSafeEqual(expected, presented)) {
    return reject;
  }
  let claims: { u?: string; s?: string; o?: string; e?: number; n?: string };
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return reject;
  }
  if (
    claims.u !== input.userId ||
    claims.s !== input.sessionId ||
    claims.o !== input.operation ||
    typeof claims.e !== "number" ||
    typeof claims.n !== "string" ||
    claims.e <= ctx.now().getTime()
  ) {
    return reject;
  }
  // Single use: the shared rate-limit store is atomic and fails closed when it is unavailable.
  const first = await ctx.rateLimit.consume(
    `fresh-grant-used:${claims.n}`,
    1,
    FRESH_PASSWORD_GRANT_TTL_MS * 2,
  );
  return first.allowed ? { ok: true } : reject;
}
