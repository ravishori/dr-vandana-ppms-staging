/**
 * Fail-closed guard for LOCAL, disposable acceptance databases.
 * Parses DATABASE_URL locally and never opens a connection.
 *
 * A local target must be:
 *  - a postgres:// or postgresql:// URL;
 *  - on the loopback interface only (localhost, 127.0.0.1 or ::1), never a Neon or any remote host;
 *  - on an explicit port other than 5432 (the machine's real PostgreSQL service keeps 5432);
 *  - a database named `ppms_local_<suffix>` (lower case letters, digits, underscore);
 *  - free of connection-string overrides (`?host=`, `?port=`, `?dbname=` ...) that could redirect it.
 * Production-like names (anything containing "prod"), `ppms_staging` and `dr_vandana_db` are refused
 * even if they would otherwise match.
 *
 * This guard is separate from `assertStagingMigrateTarget`, which is unchanged and still the only
 * way to reach a hosted staging database.
 */

export type LocalTargetGuardResult =
  | { ok: true; hostname: string; port: number; database: string }
  | { ok: false; reason: string };

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const LOCAL_DATABASE_PATTERN = /^ppms_local_[a-z0-9_]{1,40}$/;
const FORBIDDEN_DATABASES = new Set(["ppms_staging", "dr_vandana_db", "postgres", "template0", "template1"]);
const REDIRECTING_QUERY_KEYS = ["host", "hostaddr", "port", "dbname", "database", "service", "options", "user", "password"];
const SYSTEM_POSTGRES_PORT = 5432;

export function assertLocalDisposableTarget(databaseUrl: string | undefined): LocalTargetGuardResult {
  if (databaseUrl == null || databaseUrl.trim().length === 0) {
    return { ok: false, reason: "DATABASE_URL is missing." };
  }
  const trimmed = databaseUrl.trim();
  if (!(trimmed.startsWith("postgres://") || trimmed.startsWith("postgresql://"))) {
    return { ok: false, reason: "DATABASE_URL must be a postgres:// or postgresql:// URL." };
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
  if (hostname.includes("neon.tech") || hostname.includes("pg-dr-vandana")) {
    return { ok: false, reason: "Refusing: this is a hosted (Neon or production) endpoint, not a local database." };
  }
  if (!LOOPBACK_HOSTS.has(hostname)) {
    return { ok: false, reason: "Refusing: a local acceptance database must be on localhost, 127.0.0.1 or ::1." };
  }

  if (!parsed.port) {
    return { ok: false, reason: "Refusing: an explicit port is required (the default 5432 belongs to the system PostgreSQL service)." };
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return { ok: false, reason: "DATABASE_URL port is invalid." };
  }
  if (port === SYSTEM_POSTGRES_PORT) {
    return { ok: false, reason: "Refusing: port 5432 is reserved for the system PostgreSQL service." };
  }

  for (const key of REDIRECTING_QUERY_KEYS) {
    if (parsed.searchParams.has(key)) {
      return { ok: false, reason: `Refusing: the connection string must not override '${key}'.` };
    }
  }

  let database: string;
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\//, "")).trim();
  } catch {
    return { ok: false, reason: "DATABASE_URL database name is malformed." };
  }
  if (!database) {
    return { ok: false, reason: "DATABASE_URL database name is missing." };
  }
  if (database.toLowerCase().includes("prod")) {
    return { ok: false, reason: "Refusing: database name looks like production." };
  }
  if (FORBIDDEN_DATABASES.has(database.toLowerCase())) {
    return { ok: false, reason: `Refusing: database '${database}' is not a disposable local database.` };
  }
  if (!LOCAL_DATABASE_PATTERN.test(database)) {
    return { ok: false, reason: "Refusing: the database name must be ppms_local_<suffix> (lower case letters, digits, underscore)." };
  }
  return { ok: true, hostname, port, database };
}
