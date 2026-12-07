import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import {
  DEFAULT_RUNNER_OWNERS,
  MIGRATION_MANIFEST,
  applyIdentityMigrationSql,
  listMigrationFilesOnDisk,
  readIdentityMigrationFiles,
  runnerOwners,
} from "@/lib/identity/db";

describe("migration ownership, ordering and runner scope (S1-13)", () => {
  it("[TC-ENQ-070] the manifest lists every numbered migration on disk exactly once, in order, each with a down file", () => {
    const onDisk = listMigrationFilesOnDisk();
    assert.deepEqual(MIGRATION_MANIFEST.map((m) => m.file), onDisk);
    const numbers = onDisk.map((file) => Number(file.slice(0, 4)));
    assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
    assert.equal(new Set(numbers).size, numbers.length, "no duplicate migration number");
    for (const { file, owner } of MIGRATION_MANIFEST) {
      assert.ok(["identity", "appointments", "enquiry"].includes(owner), file);
      assert.ok(existsSync(join(process.cwd(), "drizzle", file.replace(/\.sql$/, ".down.sql"))), `${file} has a down file`);
    }
    // the enquiry migrations are one contiguous block (0009 to 0012)
    assert.deepEqual(MIGRATION_MANIFEST.filter((m) => m.owner === "enquiry").map((m) => m.file), ["0009_enquiry_core.sql", "0010_audit_integrity_confirmation_history.sql", "0011_s2a_audit_metadata_identity_hardening.sql", "0012_s2a_history_insert_guard_owner.sql"]);
    const enquiryIndexes = MIGRATION_MANIFEST.map((m, i) => (m.owner === "enquiry" ? i : -1)).filter((i) => i >= 0);
    assert.deepEqual(enquiryIndexes, enquiryIndexes.map((_, i) => enquiryIndexes[0] + i), "contiguous");
    // a stray SQL file that is not a numbered migration or a down file is flagged
    const stray = readdirSync(join(process.cwd(), "drizzle")).filter((name) => !/^\d{4}_.*(\.down)?\.sql$/.test(name));
    assert.deepEqual(stray, []);
  });

  it("[TC-ENQ-070] runners apply identity and appointments only; enquiry needs the explicit MIGRATE_ENQUIRY=true", () => {
    assert.deepEqual([...DEFAULT_RUNNER_OWNERS], ["identity", "appointments"]);
    assert.deepEqual(runnerOwners({}), ["identity", "appointments"]);
    assert.deepEqual(runnerOwners({ MIGRATE_ENQUIRY: "false" }), ["identity", "appointments"]);
    assert.deepEqual(runnerOwners({ MIGRATE_ENQUIRY: "TRUE" }), ["identity", "appointments"], "only the exact value opts in");
    assert.deepEqual(runnerOwners({ MIGRATE_ENQUIRY: "true" }), ["identity", "appointments", "enquiry"]);
    const runnerFiles = readIdentityMigrationFiles(runnerOwners({}));
    assert.equal(runnerFiles.length, MIGRATION_MANIFEST.length - 4);
    assert.ok(!runnerFiles.some((sql) => sql.includes("CREATE TABLE IF NOT EXISTS enquiries") || sql.includes("appointment_request_confirmations")));
    assert.equal(readIdentityMigrationFiles().length, MIGRATION_MANIFEST.length, "test worlds still apply everything");
    for (const script of ["scripts/migrate-identity.ts", "scripts/migrate-local.ts"]) {
      const code = readFileSync(script, "utf8");
      assert.match(code, /runnerOwners\(\)/, script);
      assert.match(code, /applyIdentityMigrationSql\(\(statement\) => sql\.unsafe\(statement\), owners\)/, script);
    }
  });

  it("[TC-ENQ-070] applying the runner scope to an empty database creates no enquiry objects; applying everything creates them (PGlite)", async () => {
    const withoutEnquiry = new PGlite();
    await applyIdentityMigrationSql((sql) => withoutEnquiry.exec(sql), runnerOwners({}));
    const tables = async (db: PGlite) => (await db.query("SELECT tablename AS n FROM pg_tables WHERE schemaname = 'public'")).rows.map((r) => String((r as { n: string }).n));
    const base = await tables(withoutEnquiry);
    assert.ok(base.includes("appointments") && base.includes("users"));
    assert.ok(!base.some((name) => /enquir|appointment_requests|data_key_registry/.test(name)));
    await withoutEnquiry.close();

    const everything = new PGlite();
    await applyIdentityMigrationSql((sql) => everything.exec(sql));
    const all = await tables(everything);
    for (const table of ["enquiries", "appointment_requests", "enquiry_activities", "data_key_registry"]) assert.ok(all.includes(table));
    await everything.close();
  });

  it("[TC-ENQ-070] the guard for shared and production targets is untouched, and no script or source file executes a down migration", () => {
    const migrate = readFileSync("scripts/migrate-identity.ts", "utf8");
    assert.match(migrate, /assertStagingMigrateTarget\(process\.env\.DATABASE_URL\)/);
    assert.match(migrate, /APPLY_IDENTITY_MIGRATION !== "true"/);
    const local = readFileSync("scripts/migrate-local.ts", "utf8");
    assert.match(local, /assertLocalDisposableTarget\(process\.env\.DATABASE_URL\)/);
    assert.match(local, /APPLY_LOCAL_MIGRATION !== "true"/);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules" && entry.name !== ".next") walk(full);
        } else if (/\.(ts|tsx|mjs|js)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
          const text = readFileSync(full, "utf8");
          // db.ts only names down files in a filter that EXCLUDES them; docs-governance only checks that they exist
          if (/\.down\.sql/.test(text) && !(full.includes("identity") && full.endsWith("db.ts")) && !full.endsWith("docs-governance.mjs")) offenders.push(full);
        }
      }
    };
    walk(join(process.cwd(), "src"));
    walk(join(process.cwd(), "scripts"));
    assert.deepEqual(offenders, []);
  });
});
