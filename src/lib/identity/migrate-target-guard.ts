/**
 * Fail-closed staging target guard for identity migrations.
 * Parses DATABASE_URL locally — does not open a database connection.
 * No production bypass is provided.
 *
 * Phase 1 staging provider: Neon PostgreSQL, region Singapore (owner decision
 * 2026-11-17). A staging target must be a Neon DIRECT (non-pooled) endpoint in
 * that region and use the database name below. The exact endpoint host is pinned
 * in a follow-up change once the Neon project exists; until then this guard
 * stays fail-closed for any other host. The database name is a proposal to be
 * confirmed by the owner when the project is created.
 */

export type MigrateTargetGuardResult =
  | { ok: true; hostname: string; database: string }
  | { ok: false; reason: string };

const STAGING_HOST_SUFFIX = ".ap-southeast-1.aws.neon.tech";
const POOLED_ENDPOINT_MARKER = "-pooler";
const PRODUCTION_SERVER_LABEL = "pg-dr-vandana-prod";
const STAGING_DATABASE = "ppms_staging";
const PRODUCTION_DATABASE = "dr_vandana_db";

function isPostgresScheme(url: string): boolean {
  return url.startsWith("postgres://") || url.startsWith("postgresql://");
}

function hostnameLooksLikeStaging(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host.endsWith(STAGING_HOST_SUFFIX) && !host.includes(POOLED_ENDPOINT_MARKER);
}

function hostnameLooksLikeProduction(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === PRODUCTION_SERVER_LABEL ||
    host.startsWith(`${PRODUCTION_SERVER_LABEL}.`)
  );
}

/**
 * Validate that a DATABASE_URL is an explicit Neon staging target (direct endpoint).
 * Missing, malformed, production, or ambiguous URLs fail closed.
 */
export function assertStagingMigrateTarget(
  databaseUrl: string | undefined,
): MigrateTargetGuardResult {
  if (databaseUrl == null || databaseUrl.trim().length === 0) {
    return { ok: false, reason: "DATABASE_URL is missing." };
  }

  const trimmed = databaseUrl.trim();
  if (!isPostgresScheme(trimmed)) {
    return {
      ok: false,
      reason: "DATABASE_URL must be a postgres:// or postgresql:// URL.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "DATABASE_URL is malformed and cannot be parsed." };
  }

  const hostname = parsed.hostname.trim().toLowerCase();
  if (!hostname) {
    return { ok: false, reason: "DATABASE_URL hostname is missing." };
  }

  const database = decodeURIComponent(parsed.pathname.replace(/^\//, "")).trim();
  if (!database) {
    return { ok: false, reason: "DATABASE_URL database name is missing." };
  }

  // Reject production markers before allowing staging.
  if (hostnameLooksLikeProduction(hostname)) {
    return {
      ok: false,
      reason: "Refusing to migrate: DATABASE_URL host is production (pg-dr-vandana-prod).",
    };
  }

  if (database.toLowerCase().includes("prod")) {
    return {
      ok: false,
      reason: "Refusing to migrate: DATABASE_URL database name looks like production.",
    };
  }

  if (database === PRODUCTION_DATABASE) {
    return {
      ok: false,
      reason: "Refusing to migrate: DATABASE_URL database is production (dr_vandana_db).",
    };
  }

  if (hostname.includes(POOLED_ENDPOINT_MARKER)) {
    return {
      ok: false,
      reason:
        "Refusing to migrate: use the direct (non-pooled) Neon endpoint for migrations, not the -pooler host.",
    };
  }

  const stagingHost = hostnameLooksLikeStaging(hostname);
  const stagingDatabase = database === STAGING_DATABASE;

  if (stagingHost && stagingDatabase) {
    return { ok: true, hostname, database };
  }

  if (stagingHost && !stagingDatabase) {
    return {
      ok: false,
      reason: "Refusing to migrate: a staging host must use database ppms_staging.",
    };
  }

  if (!stagingHost && stagingDatabase) {
    return {
      ok: false,
      reason:
        "Refusing to migrate: database ppms_staging requires a Neon staging host (*.ap-southeast-1.aws.neon.tech, direct endpoint).",
    };
  }

  return {
    ok: false,
    reason:
      "Refusing to migrate: DATABASE_URL is not an explicit staging target (Neon *.ap-southeast-1.aws.neon.tech direct endpoint / ppms_staging).",
  };
}
