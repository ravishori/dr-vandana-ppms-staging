import { assertLocalDisposableTarget } from "@/lib/identity/local-target-guard";

/**
 * Fail-closed guard for DESTRUCTIVE PostgreSQL tests (`*.pg.test.ts` run `DROP SCHEMA public CASCADE`).
 * A destructive test may only run against:
 *  - a local disposable database accepted by `assertLocalDisposableTarget` (loopback, explicit non-5432 port,
 *    database `ppms_local_<suffix>`, no redirecting query parameters); or
 *  - the throwaway PostgreSQL service container of the GitHub Actions job: `CI=true` AND `GITHUB_ACTIONS=true`,
 *    host localhost or 127.0.0.1, port 5432, database exactly `appointments`, no redirecting query parameters.
 * Anything else (hosted, Neon, staging, production-like, system PostgreSQL on 5432, other databases) is refused.
 * The guard only parses the URL; it never connects, and its messages never contain the URL or credentials.
 */
export type DestructiveTargetResult = { ok: true; kind: "local" | "ci" } | { ok: false; reason: string };

const CI_HOSTS = new Set(["localhost", "127.0.0.1"]);
const CI_DATABASE = "appointments";
const REDIRECTING_KEYS = ["host", "hostaddr", "port", "dbname", "database", "service", "options", "user", "password"];

export function evaluateDestructiveTestTarget(
  url: string | undefined,
  env: Record<string, string | undefined> = process.env,
): DestructiveTargetResult {
  const local = assertLocalDisposableTarget(url);
  if (local.ok) return { ok: true, kind: "local" };

  if (env.CI === "true" && env.GITHUB_ACTIONS === "true" && url) {
    try {
      const parsed = new URL(url.trim());
      const overridden = REDIRECTING_KEYS.some((key) => parsed.searchParams.has(key));
      if (
        (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") &&
        CI_HOSTS.has(parsed.hostname.toLowerCase()) &&
        parsed.port === "5432" &&
        parsed.pathname === `/${CI_DATABASE}` &&
        !overridden
      ) {
        return { ok: true, kind: "ci" };
      }
    } catch {
      // fall through to the refusal below
    }
  }
  return { ok: false, reason: local.reason };
}

/** Throws (never returns) unless the target is a validated disposable database. */
export function assertDestructiveTestTarget(url: string | undefined, env: Record<string, string | undefined> = process.env): void {
  const result = evaluateDestructiveTestTarget(url, env);
  if (!result.ok) {
    throw new Error(
      `Refusing to run destructive PostgreSQL tests: ${result.reason} ` +
        "Use a throwaway local database named ppms_local_<suffix> on a loopback port other than 5432 (see docs/ppms/ZERO_COST_DEVELOPMENT.md).",
    );
  }
}

/**
 * Used by every `*.pg.test.ts`. Not configured -> tests are skipped (as before). Configured but not a validated
 * disposable target -> throws at load time, so the file fails loudly instead of dropping anything.
 */
export function resolveDestructiveTestTarget(env: Record<string, string | undefined> = process.env): { url: string | undefined; enabled: boolean } {
  const url = env.APPOINTMENT_PG_URL;
  if (url === undefined || url.trim() === "") return { url: undefined, enabled: false };
  assertDestructiveTestTarget(url, env);
  return { url, enabled: true };
}
