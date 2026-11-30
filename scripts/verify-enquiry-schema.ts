/**
 * Owner-operated, READ-ONLY verification of the enquiry schema (migration 0009, corrected) in the database that
 * DATABASE_URL points to. It issues SELECT statements against the catalogs only: it never writes, migrates, repairs or
 * drops anything, never prints the URL or credentials, and does not need ENQUIRY_STORAGE_ENABLED.
 *
 *   npm run enquiry:verify-schema                       verify tables, constraints, triggers, functions, privileges
 *   ENQUIRY_APP_DB_ROLE=<role> npm run enquiry:verify-schema   also check the application role's privileges
 *
 * Output lists every check as PASS or FAIL. A database that received the earlier Stage 1 version of 0009 fails the
 * `column:` and `column-no-default:` checks and several constraint, trigger and function checks. Any FAIL must be escalated
 * for a separately approved repair plan; this tool performs no repair.
 */
import postgres from "postgres";

import { verifyEnquiryApplicationRole, verifyEnquirySchema } from "../src/lib/enquiry/schema-verification";
import { isPostgresUrl } from "../src/lib/identity/config";
import { formatSchemaVerification } from "../src/lib/identity/schema-verification";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!isPostgresUrl(url)) {
    process.stdout.write("NOT CONFIGURED: set DATABASE_URL to the database to inspect\n");
    process.exit(2);
  }
  const sql = postgres(url, { max: 1, prepare: false, connection: { default_transaction_read_only: true } });
  try {
    const run = async (text: string) => (await sql.unsafe(text)) as unknown as Record<string, unknown>[];
    const schema = await verifyEnquirySchema(run);
    process.stdout.write(`${formatSchemaVerification(schema)}\n`);
    let ok = schema.status === "PASS";
    const role = process.env.ENQUIRY_APP_DB_ROLE;
    if (role) {
      const app = await verifyEnquiryApplicationRole(run, role);
      process.stdout.write(`APPLICATION ROLE ${formatSchemaVerification(app)}\n`);
      ok = ok && app.status === "PASS";
    }
    process.exit(ok ? 0 : 1);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch(() => {
  process.stderr.write("FAIL enquiry schema verification could not run\n");
  process.exit(1);
});
