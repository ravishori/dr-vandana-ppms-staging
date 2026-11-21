import { eq } from "drizzle-orm";

import { recordSecurityEvent } from "@/lib/identity/audit";
import { SAFE_MESSAGES } from "@/lib/identity/constants";
import type { IdentityContext } from "@/lib/identity/context";
import { hashWithSecret } from "@/lib/identity/crypto";
import { verifyPassword } from "@/lib/identity/password-hash";
import { IDENTITY_RATE_LIMITS } from "@/lib/identity/rate-limit";
import { users } from "@/lib/identity/schema";

/**
 * Psychologist operations that need a fresh password confirmation instead of MFA.
 * The list is the designated set; adding to it is a product decision. Today the only
 * operation that exists is changing the password, which also verifies the current password
 * inside `changePasswordAuthenticated`. Future clinical or export operations must be added
 * here AND call `confirmFreshPassword` before acting.
 */
export const SENSITIVE_PSYCHOLOGIST_OPERATIONS = ["CHANGE_PASSWORD"] as const;
export type SensitivePsychologistOperation = (typeof SENSITIVE_PSYCHOLOGIST_OPERATIONS)[number];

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
    operation: SensitivePsychologistOperation;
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
