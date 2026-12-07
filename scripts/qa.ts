/**
 * Local QA account commands (QA-Foundation Q2). Local disposable database only.
 *
 *   npm run qa:seed         seed synthetic accounts with a freshly generated password
 *   npm run qa:credentials  show where the credentials live and which accounts exist (never prints a password)
 *   npm run qa:reset        remove the local credentials file (recreate the disposable database to reset data)
 *
 * The generated password is written only to `.qa-credentials.local.json` (git-ignored, owner-only permissions).
 * It is never printed, logged, committed or sent anywhere. Guard: loopback host, non-5432 port, ppms_local_* database,
 * APP_ENVIRONMENT=local, identical to seed-local-acceptance.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { assertLocalDisposableTarget } from "../src/lib/identity/local-target-guard";
import { generateLocalQaPassword } from "../src/lib/testing/credentials";

const FILE = join(process.cwd(), ".qa-credentials.local.json");
const ACCOUNTS = [
  { role: "PSYCHOLOGIST", email: "psychologist001@example.invalid" },
  { role: "PATIENT", email: "patient001@example.invalid" },
  { role: "PATIENT", email: "patient002@example.invalid" },
  { role: "SUPER_ADMIN", email: "superadmin001@example.invalid" },
  { role: "ADMIN", email: "admin001@example.invalid" },
  { role: "STAFF", email: "staff001@example.invalid" },
];
const INTERNAL_ROLES = ["SUPER_ADMIN", "ADMIN", "STAFF"] as const;

function requireLocalTarget(): string {
  if (process.env.APP_ENVIRONMENT !== "local") {
    console.error("qa commands run only with APP_ENVIRONMENT=local.");
    process.exit(1);
  }
  const target = assertLocalDisposableTarget(process.env.DATABASE_URL);
  if (!target.ok) {
    console.error(target.reason);
    process.exit(1);
  }
  return process.env.DATABASE_URL as string;
}

function seed(): void {
  requireLocalTarget();
  const password = generateLocalQaPassword();
  const internalPasswords = Object.fromEntries(
    INTERNAL_ROLES.map((role) => [role, generateLocalQaPassword()]),
  );
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", join("scripts", "seed-local-acceptance.ts")],
    {
      stdio: ["ignore", "inherit", "inherit"],
      env: {
        ...process.env,
        LOCAL_ACCEPTANCE_PASSWORD: password,
        LOCAL_INTERNAL_PASSWORDS: JSON.stringify(internalPasswords),
      },
    },
  );
  if (result.status !== 0) {
    console.error("qa:seed failed; no credentials file was written.");
    process.exit(result.status ?? 1);
  }
  writeFileSync(
    FILE,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        password,
        internalPasswords,
        accounts: ACCOUNTS,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.info(
    `Credentials written to ${FILE} (git-ignored). The password is not printed.`,
  );
}

function credentials(): void {
  if (!existsSync(FILE)) {
    console.info(
      "No local QA credentials file. Run `npm run qa:seed` against a local disposable database.",
    );
    return;
  }
  const data = JSON.parse(readFileSync(FILE, "utf8")) as {
    generatedAt: string;
    accounts: typeof ACCOUNTS;
  };
  console.info(`File: ${FILE}`);
  console.info(`Generated: ${data.generatedAt}`);
  for (const account of data.accounts)
    console.info(`${account.role}: ${account.email}`);
  console.info(
    "Open the file locally to read the password; it is never printed here.",
  );
}

function reset(): void {
  requireLocalTarget();
  rmSync(FILE, { force: true });
  console.info(
    "Removed the local credentials file. To reset the data, drop and recreate the disposable database, then run db:migrate:local and qa:seed.",
  );
}

const command = process.argv[2];
if (command === "seed") seed();
else if (command === "credentials") credentials();
else if (command === "reset") reset();
else {
  console.error("Usage: qa.ts seed|credentials|reset");
  process.exit(1);
}
