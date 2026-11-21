import {
  hasUpstashCredentials,
  resolveAppointmentRateLimitStoreMode,
} from "@/config/appointment-submission";
import { hashWithSecret } from "@/lib/identity/crypto";
import {
  enforceUpstashIdentityLimit,
  type UpstashLimitResult,
} from "@/lib/rate-limit/upstash-store";

export type IdentityRateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

export type IdentityRateLimiter = {
  consume: (key: string, maxAttempts: number, windowMs: number) => Promise<IdentityRateLimitResult>;
};

export function createMemoryRateLimiter(options?: {
  /** Injectable clock for deterministic tests (defaults to Date.now). */
  now?: () => number;
}): IdentityRateLimiter {
  const buckets = new Map<string, number[]>();
  const clock = options?.now ?? Date.now;

  return {
    async consume(key, maxAttempts, windowMs) {
      const now = clock();
      const existing = buckets.get(key) ?? [];
      const pruned = existing.filter((stamp) => now - stamp < windowMs);
      if (pruned.length >= maxAttempts) {
        buckets.set(key, pruned);
        const oldest = pruned[0] ?? now;
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((oldest + windowMs - now) / 1000),
        );
        return { allowed: false, retryAfterSeconds };
      }
      pruned.push(now);
      buckets.set(key, pruned);
      return { allowed: true };
    },
  };
}

/**
 * One in-memory limiter per server process. It used to be created on every call, and the runtime
 * builds a fresh identity context per request, so the counters never accumulated outside Upstash.
 * (Production always uses Upstash; this only affects local/development runs and fallbacks.)
 */
const processMemoryLimiter = createMemoryRateLimiter();

const MIN_SECRET_LENGTH = 32;
const CATEGORY_PATTERN = /^[a-z0-9-]{1,40}$/;

/**
 * Rate-limit keys carry email addresses, mobile numbers and IP addresses ("login-email:<email>").
 * They must never reach a third-party store (Upstash) or a log in that form. This keeps the
 * non-identifying category (for example "login-email") readable and replaces everything else with a
 * truncated keyed HMAC-SHA-256 of the WHOLE key, using AUTH_SESSION_SECRET with its own purpose
 * label. The same secret on every instance yields the same key, so limits stay shared; without the
 * secret the hash cannot be recomputed or looked up from a list of known addresses.
 * Returns null when no usable secret exists (callers must then refuse, fail-closed).
 */
export function privacySafeRateLimitKey(key: string, secret: string | undefined): string | null {
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    return null;
  }
  const colon = key.indexOf(":");
  const category = colon > 0 && CATEGORY_PATTERN.test(key.slice(0, colon)) ? key.slice(0, colon) : "k";
  return `${category}:${hashWithSecret("rate-limit-key", key, secret).slice(0, 32)}`;
}

export type IdentityRateLimiterDeps = {
  /** Defaults to the bounded Upstash identity limiter. */
  upstash?: (key: string, maxAttempts: number, windowMs: number) => Promise<UpstashLimitResult>;
  resolveMode?: () => ReturnType<typeof resolveAppointmentRateLimitStoreMode>;
  hasCredentials?: () => boolean;
  /** Defaults to AUTH_SESSION_SECRET (identical on every instance). */
  secret?: () => string | undefined;
  memory?: IdentityRateLimiter;
};

const DENY: IdentityRateLimitResult = { allowed: false, retryAfterSeconds: 60 };

export function createIdentityRateLimiter(deps: IdentityRateLimiterDeps = {}): IdentityRateLimiter {
  const memory = deps.memory ?? processMemoryLimiter;
  const upstash = deps.upstash ?? enforceUpstashIdentityLimit;
  const resolveMode = deps.resolveMode ?? (() => resolveAppointmentRateLimitStoreMode());
  const hasCredentials = deps.hasCredentials ?? (() => hasUpstashCredentials());
  const secret = deps.secret ?? (() => process.env.AUTH_SESSION_SECRET?.trim());
  return {
    async consume(key, maxAttempts, windowMs) {
      const mode = resolveMode();
      if (mode === "misconfigured") {
        return DENY;
      }
      const safeKey = privacySafeRateLimitKey(key, secret());
      if (!safeKey) {
        return DENY;
      }
      if (mode === "upstash") {
        if (!hasCredentials()) {
          return DENY;
        }
        let result: UpstashLimitResult;
        try {
          result = await upstash(safeKey, maxAttempts, windowMs);
        } catch {
          return DENY;
        }
        if (!result.ok) {
          return DENY;
        }
        if (!result.allowed) {
          return { allowed: false, retryAfterSeconds: result.retryAfterSeconds };
        }
        return { allowed: true };
      }
      return memory.consume(safeKey, maxAttempts, windowMs);
    },
  };
}

export const IDENTITY_RATE_LIMITS = {
  registerIp: { max: 5, windowMs: 15 * 60 * 1000 },
  loginIp: { max: 8, windowMs: 15 * 60 * 1000 },
  loginAccount: { max: 8, windowMs: 15 * 60 * 1000 },
  passwordResetIp: { max: 5, windowMs: 15 * 60 * 1000 },
  passwordResetEmail: { max: 3, windowMs: 15 * 60 * 1000 },
  emailResendIp: { max: 5, windowMs: 15 * 60 * 1000 },
  otpSendIp: { max: 5, windowMs: 15 * 60 * 1000 },
  otpSendAccount: { max: 5, windowMs: 15 * 60 * 1000 },
  otpSendDestination: { max: 5, windowMs: 15 * 60 * 1000 },
  otpPublicIp: { max: 5, windowMs: 15 * 60 * 1000 },
  otpVerifyIp: { max: 10, windowMs: 15 * 60 * 1000 },
  mfaVerifyIp: { max: 10, windowMs: 15 * 60 * 1000 },
  /** Authenticated password change — IP and account dimensions. */
  passwordChangeIp: { max: 5, windowMs: 15 * 60 * 1000 },
  passwordChangeAccount: { max: 5, windowMs: 15 * 60 * 1000 },
} as const;
