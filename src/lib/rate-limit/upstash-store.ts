import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

import { appointmentSubmissionConfig } from "@/config/appointment-submission";
import { logStructured } from "@/lib/observability/logger";

let redisClient: Redis | null = null;
let appointmentBurst: Ratelimit | null = null;
let appointmentWindow: Ratelimit | null = null;
let errorReportLimit: Ratelimit | null = null;
let aiAskLimit: Ratelimit | null = null;
let aiAskLimitPerMinute = 12;

function getRedis(): Redis {
  if (!redisClient) {
    // Uses UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
    redisClient = Redis.fromEnv();
  }
  return redisClient;
}

function getAppointmentLimiters(): {
  burst: Ratelimit;
  window: Ratelimit;
} {
  if (!appointmentBurst || !appointmentWindow) {
    const redis = getRedis();
    const { rateLimit } = appointmentSubmissionConfig;

    appointmentBurst = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(
        rateLimit.burstMaxAttempts,
        `${Math.floor(rateLimit.burstWindowMs / 1000)} s`,
      ),
      prefix: "drvandana:rl:appointment:burst",
      analytics: false,
    });

    appointmentWindow = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(
        rateLimit.maxAttempts,
        `${Math.floor(rateLimit.windowMs / 1000)} s`,
      ),
      prefix: "drvandana:rl:appointment:window",
      analytics: false,
    });
  }

  return { burst: appointmentBurst, window: appointmentWindow };
}

function getErrorReportLimiter(): Ratelimit {
  if (!errorReportLimit) {
    const redis = getRedis();
    const { errorReportRateLimit } = appointmentSubmissionConfig;

    errorReportLimit = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(
        errorReportRateLimit.maxAttempts,
        `${Math.floor(errorReportRateLimit.windowMs / 1000)} s`,
      ),
      prefix: "drvandana:rl:error-report",
      analytics: false,
    });
  }

  return errorReportLimit;
}

export type UpstashLimitResult =
  | { ok: true; allowed: true }
  | { ok: true; allowed: false; retryAfterSeconds: number }
  | { ok: false; reason: "store_error" };

function retryAfterSeconds(reset: number): number {
  const seconds = Math.ceil((reset - Date.now()) / 1000);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 60;
}

/**
 * Atomic distributed appointment limits (burst + window).
 * Stores only rate-limit counters under opaque key prefixes — never form data.
 */
export async function enforceUpstashAppointmentLimit(
  clientIp: string,
): Promise<UpstashLimitResult> {
  try {
    const { burst, window } = getAppointmentLimiters();
    const identity = `ip:${clientIp}`;

    const burstResult = await burst.limit(identity);
    if (!burstResult.success) {
      return {
        ok: true,
        allowed: false,
        retryAfterSeconds: retryAfterSeconds(burstResult.reset),
      };
    }

    const windowResult = await window.limit(identity);
    if (!windowResult.success) {
      return {
        ok: true,
        allowed: false,
        retryAfterSeconds: retryAfterSeconds(windowResult.reset),
      };
    }

    return { ok: true, allowed: true };
  } catch {
    return { ok: false, reason: "store_error" };
  }
}

export async function enforceUpstashAiAskLimit(
  clientIp: string,
  requestsPerMinute: number,
): Promise<UpstashLimitResult> {
  try {
    if (!aiAskLimit || aiAskLimitPerMinute !== requestsPerMinute) {
      aiAskLimitPerMinute = requestsPerMinute;
      aiAskLimit = new Ratelimit({
        redis: getRedis(),
        limiter: Ratelimit.slidingWindow(requestsPerMinute, "60 s"),
        prefix: "drvandana:rl:ai:ask",
        analytics: false,
      });
    }

    const result = await aiAskLimit.limit(`ip:${clientIp}`);
    if (!result.success) {
      return {
        ok: true,
        allowed: false,
        retryAfterSeconds: retryAfterSeconds(result.reset),
      };
    }
    return { ok: true, allowed: true };
  } catch {
    return { ok: false, reason: "store_error" };
  }
}

export async function enforceUpstashErrorReportLimit(
  clientIp: string,
): Promise<UpstashLimitResult> {
  try {
    const limiter = getErrorReportLimiter();
    const result = await limiter.limit(`ip:${clientIp}`);

    if (!result.success) {
      return {
        ok: true,
        allowed: false,
        retryAfterSeconds: retryAfterSeconds(result.reset),
      };
    }

    return { ok: true, allowed: true };
  } catch {
    return { ok: false, reason: "store_error" };
  }
}

/** Test helper — clears cached Redis/ratelimit clients. */
const identityLimiters = new Map<string, Ratelimit>();

/**
 * Identity flows (login, OTP, password reset, fresh-password) use their OWN bounded Redis client.
 * The shared client used by the public enquiry and AI limiters is unchanged.
 *
 * Latency bound: every request is aborted after IDENTITY_UPSTASH_TIMEOUT_MS and retried at most
 * once, so a limiter call finishes (as a denial) in about 2 x timeout + 100 ms in the worst case.
 *
 * Fail-closed: `@upstash/ratelimit` by default resolves `success: true` with reason "timeout" after
 * 5 seconds, which would silently ALLOW requests while Redis is slow. That internal timer is
 * disabled (`timeout: 0`) and the abort signal on the client does the bounding instead; any such
 * "timeout" result is still treated as a store error as a second line of defence.
 */
export const IDENTITY_UPSTASH_TIMEOUT_MS = 2000;
export const IDENTITY_UPSTASH_RETRIES = 1;

let identityRedis: Redis | null = null;

export function createIdentityRedis(options?: {
  url?: string;
  token?: string;
  timeoutMs?: number;
}): Redis {
  const url = options?.url ?? process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = options?.token ?? process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) {
    throw new Error("UPSTASH_CREDENTIALS_MISSING");
  }
  const timeoutMs = options?.timeoutMs ?? IDENTITY_UPSTASH_TIMEOUT_MS;
  return new Redis({
    url,
    token,
    retry: { retries: IDENTITY_UPSTASH_RETRIES, backoff: () => 100 },
    signal: () => AbortSignal.timeout(timeoutMs),
  });
}

function getIdentityRedis(): Redis {
  if (!identityRedis) {
    identityRedis = createIdentityRedis();
  }
  return identityRedis;
}

/** Test helper: inject a client (for example one pointed at a fake REST endpoint). */
export function setIdentityRedisForTests(client: Redis | null): void {
  identityRedis = client;
  identityLimiters.clear();
}

/**
 * Sliding-window limit for identity flows (login, OTP, reset). Fails closed to the caller via
 * { ok: false } on any Redis error, timeout or abnormal result; never logs keys, URLs or tokens.
 * Callers must pass privacy-safe keys (see `privacySafeRateLimitKey` in identity/rate-limit.ts).
 */
export async function enforceUpstashIdentityLimit(
  key: string,
  maxAttempts: number,
  windowMs: number,
): Promise<UpstashLimitResult> {
  try {
    const windowSeconds = Math.max(1, Math.floor(windowMs / 1000));
    const cacheKey = `${maxAttempts}:${windowSeconds}`;
    let limiter = identityLimiters.get(cacheKey);
    if (!limiter) {
      limiter = new Ratelimit({
        redis: getIdentityRedis(),
        limiter: Ratelimit.slidingWindow(maxAttempts, `${windowSeconds} s`),
        prefix: "drvandana:rl:identity",
        analytics: false,
        timeout: 0,
      });
      identityLimiters.set(cacheKey, limiter);
    }
    const result = await limiter.limit(key);
    if (result.reason === "timeout") {
      throw new Error("UPSTASH_LIMITER_TIMEOUT");
    }
    if (!result.success) {
      return {
        ok: true,
        allowed: false,
        retryAfterSeconds: retryAfterSeconds(result.reset),
      };
    }
    return { ok: true, allowed: true };
  } catch {
    logStructured("ERROR", {
      operation: "enforceUpstashIdentityLimit",
      code: "UPSTASH_STORE_ERROR",
      source: "CONFIGURATION",
    });
    return { ok: false, reason: "store_error" };
  }
}

export function resetUpstashClientsForTests(): void {
  identityLimiters.clear();
  identityRedis = null;
  redisClient = null;
  appointmentBurst = null;
  appointmentWindow = null;
  errorReportLimit = null;
  aiAskLimit = null;
}
