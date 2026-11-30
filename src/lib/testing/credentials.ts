import { createHmac, randomBytes } from "node:crypto";

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/identity/password-policy";

/**
 * Generated credentials for TESTS and local QA accounts (QA-Foundation Q2).
 *
 *  - No password is written in source: each is derived as HMAC-SHA-256(seed, label), so it is high-entropy, unique per
 *    label, reproducible within one run (the same label returns the same value), and different on every new run.
 *  - The seed is random per process by default. `QA_TEST_SEED` (at least 32 characters) makes a run reproducible on purpose;
 *    it is a test seed and must never be a production secret.
 *  - Values satisfy the real password policy (length, no spaces, not common), so tests exercise the same checks as production.
 *  - Nothing here prints or logs a password, and none of these helpers is imported by application code.
 */
const MIN_SEED_LENGTH = 32;

function resolveSeed(explicit?: string): string {
  const candidate = explicit ?? process.env.QA_TEST_SEED;
  if (candidate !== undefined && candidate !== "") {
    if (candidate.length < MIN_SEED_LENGTH) {
      throw new Error(`QA_TEST_SEED must be at least ${MIN_SEED_LENGTH} characters.`);
    }
    return candidate;
  }
  return randomBytes(32).toString("hex");
}

const PROCESS_SEED = resolveSeed();

/** Deterministic password for `label` under `seed` (defaults to this process's seed). */
export function generateTestPassword(label: string, seed: string = PROCESS_SEED): string {
  if (label.trim() === "") throw new Error("A credential label is required.");
  const digest = createHmac("sha256", seed).update(`ppms-test-credential:${label}`).digest("base64url");
  // Prefix keeps the value readable as a test credential in a debugger; the HMAC body carries the entropy.
  const value = `Tc-${digest.slice(0, 30)}`;
  if (value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    throw new Error("Generated test password violates the password policy bounds.");
  }
  return value;
}

export type CredentialFactory = {
  readonly seedFingerprint: string;
  password(label: string): string;
};

/** A factory bound to one seed (random unless given), for code that wants an explicit handle instead of the process seed. */
export function createCredentialFactory(options?: { seed?: string }): CredentialFactory {
  const seed = resolveSeed(options?.seed);
  return {
    seedFingerprint: createHmac("sha256", seed).update("fingerprint").digest("hex").slice(0, 8),
    password: (label: string) => generateTestPassword(label, seed),
  };
}

/** A random one-off password for QA accounts seeded into a local database; independent of the process seed. */
export function generateLocalQaPassword(): string {
  return `Qa-${randomBytes(24).toString("base64url")}`;
}
