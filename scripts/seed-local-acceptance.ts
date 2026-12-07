/**
 * Seeds SYNTHETIC accounts into a LOCAL disposable acceptance database only.
 * Same guard as migrate-local: loopback host, explicit non-5432 port, ppms_local_* database,
 * APP_ENVIRONMENT=local. Never Neon, staging or production. No real people or addresses:
 * every email uses the reserved .invalid domain. The shared password comes from the environment
 * (LOCAL_ACCEPTANCE_PASSWORD) and is never written to the repository.
 */
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

import { seedTestPracticeConfiguration } from "../src/lib/appointments/seed";
import { seedIdentityCatalog } from "../src/lib/identity/catalog";
import { loadIdentityConfig } from "../src/lib/identity/config";
import { practiceSchema } from "../src/lib/identity/db";
import { createMemoryEmailService } from "../src/lib/identity/email-service";
import { assertLocalDisposableTarget } from "../src/lib/identity/local-target-guard";
import {
  createOtpService,
  createTestOtpProvider,
} from "../src/lib/identity/otp";
import { provisionPrivilegedUser } from "../src/lib/identity/provision";
import { createMemoryRateLimiter } from "../src/lib/identity/rate-limit";
import { registerPatient } from "../src/lib/identity/registration";
import {
  requestPhoneOtpForPendingUser,
  verifyEmailToken,
  verifyPhoneOtpAndActivate,
} from "../src/lib/identity/verification";

const PSYCHOLOGIST = {
  email: "psychologist001@example.invalid",
  mobile: "9876500101",
  name: "Synthetic Psychologist",
};
const PATIENTS = [
  {
    email: "patient001@example.invalid",
    mobile: "9876500102",
    name: "Synthetic Patient One",
  },
  {
    email: "patient002@example.invalid",
    mobile: "9876500103",
    name: "Synthetic Patient Two",
  },
];

const INTERNAL = [
  {
    role: "SUPER_ADMIN",
    email: "superadmin001@example.invalid",
    name: "Synthetic Super Admin",
  },
  { role: "ADMIN", email: "admin001@example.invalid", name: "Synthetic Admin" },
  { role: "STAFF", email: "staff001@example.invalid", name: "Synthetic Staff" },
] as const;

async function main() {
  if (process.env.APP_ENVIRONMENT !== "local") {
    console.error(
      "seed-local-acceptance runs only with APP_ENVIRONMENT=local.",
    );
    process.exit(1);
  }
  const target = assertLocalDisposableTarget(process.env.DATABASE_URL);
  if (!target.ok) {
    console.error(target.reason);
    process.exit(1);
  }
  const password = process.env.LOCAL_ACCEPTANCE_PASSWORD;
  if (!password || password.length < 12) {
    console.error(
      "Set LOCAL_ACCEPTANCE_PASSWORD (a synthetic password of at least 12 characters).",
    );
    process.exit(1);
  }
  const url = process.env.DATABASE_URL as string;
  const sql = postgres(url, { max: 1, prepare: false });
  try {
    const db = drizzle(sql, { schema: practiceSchema });
    const config = loadIdentityConfig({
      nodeEnv: "development",
      sessionSecret: "local-acceptance-seed-secret-0123456789abcdef",
      mfaEncryptionKey:
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      otpProvider: "test",
      appBaseUrl: "http://localhost:3000",
      registrationEnabled: true,
      identityProvisionEnabled: true,
      databaseUrl: url,
    });
    await seedIdentityCatalog(db, new Date());
    const email = createMemoryEmailService();
    const otpProvider = createTestOtpProvider();
    const base = {
      db,
      config,
      now: () => new Date(),
      email,
      rateLimit: createMemoryRateLimiter(),
    };
    const ctx = { ...base, otp: createOtpService(base, otpProvider) };

    const psychologist = await provisionPrivilegedUser(ctx, {
      role: "PSYCHOLOGIST",
      email: PSYCHOLOGIST.email,
      password,
      displayName: PSYCHOLOGIST.name,
      mobile: PSYCHOLOGIST.mobile,
    });
    if (!psychologist.ok) {
      console.error(`Psychologist not created: ${psychologist.message}`);
      process.exit(1);
    }
    await seedTestPracticeConfiguration(db, psychologist.userId, new Date());
    console.info(`psychologist: ${PSYCHOLOGIST.email}`);

    for (const patient of PATIENTS) {
      const registered = await registerPatient(ctx, {
        displayName: patient.name,
        email: patient.email,
        mobile: patient.mobile,
        password,
        passwordConfirm: password,
        acceptedTerms: true,
        ip: "127.0.0.1",
      });
      if (!registered.ok) {
        console.error(`Patient ${patient.email} not created.`);
        process.exit(1);
      }
      const last = email.messages.at(-1)?.text ?? "";
      const token = last.match(/verify-email\?token=([^&\s]+)/)?.[1];
      if (
        !token ||
        !(await verifyEmailToken(ctx, decodeURIComponent(token))).ok
      ) {
        console.error(`Email verification failed for ${patient.email}.`);
        process.exit(1);
      }
      await requestPhoneOtpForPendingUser(ctx, {
        email: patient.email,
        ip: "127.0.0.1",
      });
      const code = otpProvider.peekLastCode(`+91${patient.mobile}`);
      if (
        !code ||
        !(
          await verifyPhoneOtpAndActivate(ctx, {
            email: patient.email,
            code,
            ip: "127.0.0.1",
          })
        ).ok
      ) {
        console.error(`Phone verification failed for ${patient.email}.`);
        process.exit(1);
      }
      console.info(`patient: ${patient.email}`);
    }
    // Internal accounts: one unique generated password per role (never reuses the shared one).
    const internalPasswords = JSON.parse(
      process.env.LOCAL_INTERNAL_PASSWORDS ?? "{}",
    ) as Record<string, string>;
    for (const account of INTERNAL) {
      const internalPassword = internalPasswords[account.role];
      if (
        !internalPassword ||
        internalPassword.length < 12 ||
        internalPassword === password
      ) {
        console.error(
          `Set a unique LOCAL_INTERNAL_PASSWORDS entry for ${account.role}.`,
        );
        process.exit(1);
      }
      const created = await provisionPrivilegedUser(ctx, {
        role: account.role,
        email: account.email,
        password: internalPassword,
        displayName: account.name,
      });
      if (!created.ok) {
        console.error(`${account.role} not created: ${created.message}`);
        process.exit(1);
      }
      console.info(`${account.role.toLowerCase()}: ${account.email}`);
    }
    console.info("Synthetic accounts ready (local only).");
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error: unknown) => {
  console.error("Local seeding failed.");
  console.error(error);
  process.exit(1);
});
