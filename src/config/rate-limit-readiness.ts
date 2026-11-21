import {
  hasUpstashCredentials,
  resolveAppointmentRateLimitStoreMode,
} from "@/config/appointment-submission";

/**
 * Readiness of the distributed rate-limit store used by login, OTP, password recovery and
 * fresh-password checks.
 *
 * In any production build (NODE_ENV=production, which includes hosted staging) the store MUST be
 * Upstash, with credentials, and AUTH_SESSION_SECRET must be usable (rate-limit keys are keyed
 * HMACs of it, so every instance needs the same secret). Otherwise identity operations are refused
 * (fail-closed) - so this is surfaced loudly at startup and in the operator gates instead of
 * leaving a running site where nobody can sign in. It never prints secret values.
 */
export type RateLimitReadiness =
  | { status: "NOT_REQUIRED"; message: string }
  | { status: "READY"; message: string }
  | { status: "MISCONFIGURED"; message: string; missing: string[] };

type Env = Record<string, string | undefined>;

export function evaluateIdentityRateLimitReadiness(env: Env = process.env): RateLimitReadiness {
  if (env.NODE_ENV !== "production") {
    return { status: "NOT_REQUIRED", message: "Non-production build: the in-memory limiter is allowed." };
  }
  const missing: string[] = [];
  const mode = resolveAppointmentRateLimitStoreMode(env.NODE_ENV, env.APPOINTMENT_RATE_LIMIT_STORE);
  if (mode !== "upstash") {
    missing.push("APPOINTMENT_RATE_LIMIT_STORE=upstash");
  }
  if (!hasUpstashCredentials(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN)) {
    missing.push("UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN");
  }
  const secret = env.AUTH_SESSION_SECRET?.trim();
  if (!secret || secret.length < 32) {
    missing.push("AUTH_SESSION_SECRET (32+ characters, identical on every instance)");
  }
  if (missing.length > 0) {
    return {
      status: "MISCONFIGURED",
      missing,
      message: `Login, OTP and password recovery are refused until this is fixed. Missing or invalid: ${missing.join("; ")}.`,
    };
  }
  return {
    status: "READY",
    message: "Upstash store and secret are configured (connectivity is not verified by configuration alone).",
  };
}
