/**
 * Hosted-staging synthetic account seeding (library; run only from scripts/seed-staging.ts).
 * Never imported by application routes or server actions.
 *
 * Guards (all must hold):
 *  - APP_ENVIRONMENT is exactly `staging`;
 *  - CLINICAL_ACCESS_ENABLED is exactly `false` (explicitly set, not merely absent);
 *  - PATIENT_REGISTRATION_ENABLED is not `true`;
 *  - STAGING_SEED_ENABLED is exactly `true` (explicit operator opt-in);
 *  - STAGING_SEED_PASSWORD is present (never printed);
 *  - DATABASE_URL passes `assertStagingMigrateTarget` (Neon Singapore direct endpoint, database ppms_staging;
 *    production, pooled, local and unknown targets are refused). That guard is reused unchanged.
 * Identities are fixed constants on the reserved `.invalid` domain; nothing about them is caller-controlled.
 */
import { eq } from "drizzle-orm";

import { assertStagingMigrateTarget } from "@/lib/identity/migrate-target-guard";
import type { IdentityContext } from "@/lib/identity/context";
import type { createMemoryEmailService } from "@/lib/identity/email-service";
import { normalizeEmail } from "@/lib/identity/normalize";
import type { createTestOtpProvider } from "@/lib/identity/otp";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { registerPatient } from "@/lib/identity/registration";
import { users } from "@/lib/identity/schema";
import {
  requestPhoneOtpForPendingUser,
  verifyEmailToken,
  verifyPhoneOtpAndActivate,
} from "@/lib/identity/verification";

export const STAGING_SEED_ACCOUNTS = [
  { role: "PSYCHOLOGIST", email: "psychologist001@example.invalid", mobile: "9876500201", displayName: "Synthetic Psychologist" },
  { role: "PATIENT", email: "patient001@example.invalid", mobile: "9876500202", displayName: "Synthetic Patient One" },
  { role: "PATIENT", email: "patient002@example.invalid", mobile: "9876500203", displayName: "Synthetic Patient Two" },
] as const;

export type StagingSeedGuardResult = { ok: true } | { ok: false; reasons: string[] };

type Env = Record<string, string | undefined>;

/** Pure check. Reasons are generic text: they never include the database URL, host or any secret. */
export function evaluateStagingSeedGuards(env: Env = process.env): StagingSeedGuardResult {
  const reasons: string[] = [];
  if (env.APP_ENVIRONMENT?.trim() !== "staging") {
    reasons.push("APP_ENVIRONMENT must be exactly staging.");
  }
  if (env.CLINICAL_ACCESS_ENABLED?.trim() !== "false") {
    reasons.push("CLINICAL_ACCESS_ENABLED must be explicitly set to false.");
  }
  if (env.PATIENT_REGISTRATION_ENABLED?.trim() === "true") {
    reasons.push("PATIENT_REGISTRATION_ENABLED must not be true.");
  }
  if (env.STAGING_SEED_ENABLED?.trim() !== "true") {
    reasons.push("STAGING_SEED_ENABLED must be exactly true.");
  }
  const password = env.STAGING_SEED_PASSWORD;
  if (!password || password.length < 12) {
    reasons.push("STAGING_SEED_PASSWORD must be set (at least 12 characters).");
  }
  const target = assertStagingMigrateTarget(env.DATABASE_URL);
  if (!target.ok) {
    // The guard's reasons never echo the URL; keep only a fixed sentence here regardless.
    reasons.push("DATABASE_URL is not the approved staging database target (Neon Singapore direct endpoint, ppms_staging).");
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

export type StagingSeedStatus = "created" | "exists" | "would_create" | "failed";
export type StagingSeedRow = { email: string; role: string; status: StagingSeedStatus };

/**
 * Creates any missing synthetic account; never touches an existing one (credentials are not reset).
 * Patients use in-memory email and OTP stand-ins, so no real message is ever sent.
 */
export async function seedStagingAccounts(
  ctx: IdentityContext,
  deps: {
    password: string;
    email: ReturnType<typeof createMemoryEmailService>;
    otpProvider: ReturnType<typeof createTestOtpProvider>;
  },
): Promise<StagingSeedRow[]> {
  const rows: StagingSeedRow[] = [];
  for (const account of STAGING_SEED_ACCOUNTS) {
    const [existing] = await ctx.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.emailNormalized, normalizeEmail(account.email)))
      .limit(1);
    if (existing) {
      rows.push({ email: account.email, role: account.role, status: "exists" });
      continue;
    }
    const ok =
      account.role === "PSYCHOLOGIST"
        ? await createPsychologist(ctx, deps.password, account)
        : await createPatient(ctx, deps, account);
    rows.push({ email: account.email, role: account.role, status: ok ? "created" : "failed" });
  }
  return rows;
}

export function planStagingSeed(): StagingSeedRow[] {
  return STAGING_SEED_ACCOUNTS.map((a) => ({ email: a.email, role: a.role, status: "would_create" as const }));
}

async function createPsychologist(
  ctx: IdentityContext,
  password: string,
  account: (typeof STAGING_SEED_ACCOUNTS)[number],
): Promise<boolean> {
  const result = await provisionPrivilegedUser(ctx, {
    role: "PSYCHOLOGIST",
    email: account.email,
    password,
    displayName: account.displayName,
    mobile: account.mobile,
  });
  return result.ok;
}

async function createPatient(
  ctx: IdentityContext,
  deps: { password: string; email: ReturnType<typeof createMemoryEmailService>; otpProvider: ReturnType<typeof createTestOtpProvider> },
  account: (typeof STAGING_SEED_ACCOUNTS)[number],
): Promise<boolean> {
  const registered = await registerPatient(ctx, {
    displayName: account.displayName,
    email: account.email,
    mobile: account.mobile,
    password: deps.password,
    passwordConfirm: deps.password,
    acceptedTerms: true,
    ip: "127.0.0.1",
  });
  if (!registered.ok) {
    return false;
  }
  const token = deps.email.messages.at(-1)?.text.match(/verify-email\?token=([^&\s]+)/)?.[1];
  if (!token || !(await verifyEmailToken(ctx, decodeURIComponent(token))).ok) {
    return false;
  }
  await requestPhoneOtpForPendingUser(ctx, { email: account.email, ip: "127.0.0.1" });
  const code = deps.otpProvider.peekLastCode(`+91${account.mobile}`);
  if (!code) {
    return false;
  }
  return (await verifyPhoneOtpAndActivate(ctx, { email: account.email, code, ip: "127.0.0.1" })).ok;
}
