/**
 * Hosted-staging synthetic account seeding. Operator-run from a terminal only.
 * Not a route, not a server action, not imported by the application.
 *
 * Refuses unless every guard in evaluateStagingSeedGuards holds. Never prints the database URL,
 * passwords, hashes, tokens or OTPs. `--dry-run` (or STAGING_SEED_DRY_RUN=true) validates the guards and
 * lists what would be created WITHOUT connecting to any database.
 * Re-running is safe: existing accounts are left untouched (credentials are never reset).
 */
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

import { seedIdentityCatalog } from "../src/lib/identity/catalog";
import { loadIdentityConfig } from "../src/lib/identity/config";
import { practiceSchema } from "../src/lib/identity/db";
import { createMemoryEmailService } from "../src/lib/identity/email-service";
import { createOtpService, createTestOtpProvider } from "../src/lib/identity/otp";
import { createMemoryRateLimiter } from "../src/lib/identity/rate-limit";
import {
  evaluateStagingSeedGuards,
  planStagingSeed,
  seedStagingAccounts,
  STAGING_SEED_ACCOUNTS,
  type StagingSeedPasswordVar,
  type StagingSeedRow,
} from "../src/lib/identity/staging-seed";

function print(rows: StagingSeedRow[]) {
  for (const row of rows) {
    process.stdout.write(`${row.status.padEnd(12)} ${row.role.padEnd(12)} ${row.email}\n`);
  }
}

async function main() {
  const guard = evaluateStagingSeedGuards();
  if (!guard.ok) {
    process.stderr.write("Refusing to seed staging:\n");
    for (const reason of guard.reasons) {
      process.stderr.write(` - ${reason}\n`);
    }
    process.exit(1);
  }
  const dryRun = process.argv.includes("--dry-run") || process.env.STAGING_SEED_DRY_RUN === "true";
  if (dryRun) {
    process.stdout.write("Dry run: guards passed, no database connection was made. Would create any of:\n");
    print(planStagingSeed());
    return;
  }

  const url = process.env.DATABASE_URL as string;
  const passwords = Object.fromEntries(
    STAGING_SEED_ACCOUNTS.map((a) => [a.passwordVar, process.env[a.passwordVar] as string]),
  ) as Record<StagingSeedPasswordVar, string>;
  const sql = postgres(url, { max: 1, prepare: false });
  try {
    const db = drizzle(sql, { schema: practiceSchema });
    const config = loadIdentityConfig({
      nodeEnv: "development",
      sessionSecret: "staging-seed-local-only-secret-0123456789abcdef",
      mfaEncryptionKey: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      otpProvider: "test",
      appBaseUrl: "http://localhost:3000",
      registrationEnabled: true, // script-local only; the deployed app keeps registration off
      identityProvisionEnabled: true,
      databaseUrl: url,
    });
    await seedIdentityCatalog(db, new Date());
    const email = createMemoryEmailService();
    const otpProvider = createTestOtpProvider();
    const base = { db, config, now: () => new Date(), email, rateLimit: createMemoryRateLimiter() };
    const ctx = { ...base, otp: createOtpService(base, otpProvider) };
    const rows = await seedStagingAccounts(ctx, { passwords, email, otpProvider });
    print(rows);
    if (rows.some((row) => row.status === "failed")) {
      process.stderr.write("One or more accounts could not be created.\n");
      process.exit(1);
    }
    process.stdout.write("Staging seed finished (synthetic accounts only).\n");
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error: unknown) => {
  // Error messages from the driver can contain host names; print only the error class.
  const kind = error instanceof Error ? error.name : "Error";
  process.stderr.write(`Staging seed failed (${kind}). Details are withheld to avoid leaking connection information.\n`);
  process.exit(1);
});
