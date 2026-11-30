/**
 * Applies the identity/appointment migrations to a LOCAL, disposable acceptance database only.
 * Refuses everything else (Neon, staging, production, port 5432, non ppms_local_* names) BEFORE
 * any connection. Hosted staging still goes through scripts/migrate-identity.ts and its own guard.
 */
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

import { seedIdentityCatalog } from "../src/lib/identity/catalog";
import { applyIdentityMigrationSql, practiceSchema, runnerOwners } from "../src/lib/identity/db";
import { verifyEnquirySchema } from "../src/lib/enquiry/schema-verification";
import { assertLocalDisposableTarget } from "../src/lib/identity/local-target-guard";
import {
  formatSchemaVerification,
  verifyPracticeSchema,
} from "../src/lib/identity/schema-verification";

async function main() {
  if (process.env.APP_ENVIRONMENT !== "local") {
    console.error("migrate-local runs only with APP_ENVIRONMENT=local.");
    process.exit(1);
  }
  const target = assertLocalDisposableTarget(process.env.DATABASE_URL);
  if (!target.ok) {
    console.error(target.reason);
    process.exit(1);
  }
  if (process.env.APPLY_LOCAL_MIGRATION !== "true") {
    console.error("Refusing to migrate. Set APPLY_LOCAL_MIGRATION=true to apply to the local disposable database.");
    process.exit(1);
  }
  const databaseUrl = process.env.DATABASE_URL as string;
  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    const owners = runnerOwners();
    await applyIdentityMigrationSql((statement) => sql.unsafe(statement), owners);
    const db = drizzle(sql, { schema: practiceSchema });
    await seedIdentityCatalog(db, new Date());
    const verification = await verifyPracticeSchema(async (text) => {
      const rows = await sql.unsafe(text);
      return rows as unknown as Record<string, unknown>[];
    });
    if (verification.status !== "PASS") {
      console.error(formatSchemaVerification(verification));
      process.exit(1);
    }
    if (owners.includes("enquiry")) {
      const enquiry = await verifyEnquirySchema(async (text) => {
        const rows = await sql.unsafe(text);
        return rows as unknown as Record<string, unknown>[];
      });
      if (enquiry.status !== "PASS") {
        console.error(formatSchemaVerification(enquiry));
        process.exit(1);
      }
    }
    console.info(`Local migration applied to ${target.database} on ${target.hostname}:${target.port}.`);
    console.info("SCHEMA PASS");
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error: unknown) => {
  console.error("Local migration failed.");
  console.error(error);
  process.exit(1);
});
