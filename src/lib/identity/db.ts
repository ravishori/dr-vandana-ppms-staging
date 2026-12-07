import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { appointmentSchema } from "@/lib/appointments/schema";
import {
  isPostgresUrl,
  type IdentityRuntimeConfig,
} from "@/lib/identity/config";
import { identitySchema } from "@/lib/identity/schema";

export const practiceSchema = {
  ...identitySchema,
  ...appointmentSchema,
};

export type IdentityDb = PostgresJsDatabase<typeof practiceSchema>;

const globalForIdentity = globalThis as unknown as {
  drvIdentitySql?: ReturnType<typeof postgres>;
  drvIdentityDb?: IdentityDb;
};

function createPostgresClient(url: string) {
  return postgres(url, {
    max: 1,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false,
  });
}

export function getIdentityDb(config: IdentityRuntimeConfig): IdentityDb {
  if (!isPostgresUrl(config.databaseUrl)) {
    throw new Error("DATABASE_NOT_CONFIGURED");
  }
  if (globalForIdentity.drvIdentityDb && globalForIdentity.drvIdentitySql) {
    return globalForIdentity.drvIdentityDb;
  }
  const sql = createPostgresClient(config.databaseUrl as string);
  const db = drizzle(sql, { schema: practiceSchema });
  globalForIdentity.drvIdentitySql = sql;
  globalForIdentity.drvIdentityDb = db;
  return db;
}

export function resetIdentityDbForTests(): void {
  globalForIdentity.drvIdentitySql = undefined;
  globalForIdentity.drvIdentityDb = undefined;
}

/**
 * Migration ownership. Every numbered, non-down file in drizzle/ must appear here exactly once, in order
 * (a test enforces it). The owner decides which runners apply it:
 *  - identity and appointments: applied by every runner (the historical scope);
 *  - enquiry: applied only when a runner is explicitly asked to include it (MIGRATE_ENQUIRY=true), so a normal
 *    staging or local migration never creates enquiry tables by accident. Test worlds apply everything.
 */
export type MigrationOwner = "identity" | "appointments" | "enquiry";

export const MIGRATION_MANIFEST: readonly { file: string; owner: MigrationOwner }[] = [
  { file: "0001_identity_foundation.sql", owner: "identity" },
  { file: "0002_mfa_replay_guard.sql", owner: "identity" },
  { file: "0003_appointment_engine.sql", owner: "appointments" },
  { file: "0004_booking_idempotency.sql", owner: "appointments" },
  { file: "0005_notification_dispatch.sql", owner: "appointments" },
  { file: "0006_otp_delivery_metadata.sql", owner: "identity" },
  { file: "0007_must_change_password.sql", owner: "identity" },
  { file: "0008_availability_constraints.sql", owner: "appointments" },
  { file: "0009_enquiry_core.sql", owner: "enquiry" },
  { file: "0010_audit_integrity_confirmation_history.sql", owner: "enquiry" },
  { file: "0011_s2a_audit_metadata_identity_hardening.sql", owner: "enquiry" },
  { file: "0012_s2a_history_insert_guard_owner.sql", owner: "enquiry" },
  { file: "0013_error_events.sql", owner: "identity" },
  { file: "0014_admin_rbac.sql", owner: "identity" },
];

export const DEFAULT_RUNNER_OWNERS: readonly MigrationOwner[] = ["identity", "appointments"];

export function listMigrationFilesOnDisk(): string[] {
  return readdirSync(join(process.cwd(), "drizzle"))
    .filter((name) => /^\d+_.*\.sql$/.test(name) && !name.endsWith(".down.sql"))
    .sort();
}

/** SQL text of the migrations owned by `owners` (default: all owners, as test worlds need), in manifest order. */
export function readIdentityMigrationFiles(
  owners: readonly MigrationOwner[] = ["identity", "appointments", "enquiry"],
): string[] {
  const directory = join(process.cwd(), "drizzle");
  const onDisk = listMigrationFilesOnDisk();
  const listed = MIGRATION_MANIFEST.map((entry) => entry.file);
  if (onDisk.join("|") !== listed.join("|")) {
    throw new Error("MIGRATION_MANIFEST_OUT_OF_SYNC");
  }
  return MIGRATION_MANIFEST.filter((entry) => owners.includes(entry.owner)).map((entry) =>
    readFileSync(join(directory, entry.file), "utf8"),
  );
}

export async function applyIdentityMigrationSql(
  execSql: (sql: string) => Promise<unknown>,
  owners?: readonly MigrationOwner[],
): Promise<void> {
  for (const sql of readIdentityMigrationFiles(owners)) {
    await execSql(sql);
  }
}

/** Owners a CLI runner should apply: the historical scope, plus enquiry only on explicit request. */
export function runnerOwners(env: Record<string, string | undefined> = process.env): MigrationOwner[] {
  return env.MIGRATE_ENQUIRY === "true" ? [...DEFAULT_RUNNER_OWNERS, "enquiry"] : [...DEFAULT_RUNNER_OWNERS];
}
