import { loadEnquiryKeyring, type EnquiryEnv, type EnquiryKeyring } from "@/lib/enquiry/config";
import { verifyEnquirySchema } from "@/lib/enquiry/schema-verification";
import type { SchemaQueryFn } from "@/lib/identity/schema-verification";

/**
 * Cached, fail-closed runtime gate for enquiry storage.
 *
 *  - `validateEnquiryConfigAtStartup()` is called when the server starts (instrumentation). With storage disabled it does
 *    nothing beyond rejecting a malformed ENQUIRY_STORAGE_ENABLED value. With storage enabled, any invalid key
 *    configuration throws and stops startup, in every environment.
 *  - `openEnquiryStorage()` is the only way later code may obtain the keyring for a write or read: it re-uses the validated
 *    configuration (a failure is remembered and re-thrown, never retried into success) and requires the enquiry
 *    schema (migration 0009, with working triggers and privileges) to be present before returning.
 */
export class EnquiryStorageError extends Error {
  readonly code: "disabled" | "config_invalid" | "schema_not_ready";
  readonly failedChecks: string[];
  constructor(code: EnquiryStorageError["code"], failedChecks: string[] = []) {
    super(`Enquiry storage unavailable: ${code}`);
    this.name = "EnquiryStorageError";
    this.code = code;
    this.failedChecks = failedChecks;
  }
}

type Cached = { ok: true; ring: EnquiryKeyring } | { ok: false; error: unknown };
let cachedConfig: Cached | undefined;
let schemaReady = false;

export function resetEnquiryRuntimeForTests(): void {
  cachedConfig = undefined;
  schemaReady = false;
}

function load(env: EnquiryEnv): Cached {
  if (cachedConfig) return cachedConfig;
  try {
    cachedConfig = { ok: true, ring: loadEnquiryKeyring(env) };
  } catch (error) {
    cachedConfig = { ok: false, error };
  }
  return cachedConfig;
}

/** Throws (stopping startup) when the enquiry configuration is invalid; returns whether storage is enabled. */
export function validateEnquiryConfigAtStartup(env: EnquiryEnv = process.env): boolean {
  const result = load(env);
  if (!result.ok) throw result.error;
  return result.ring.enabled;
}

export async function openEnquiryStorage(options: {
  query: SchemaQueryFn;
  env?: EnquiryEnv;
}): Promise<{ ring: EnquiryKeyring }> {
  const result = load(options.env ?? process.env);
  if (!result.ok) throw new EnquiryStorageError("config_invalid");
  if (!result.ring.enabled) throw new EnquiryStorageError("disabled");
  if (!schemaReady) {
    const report = await verifyEnquirySchema(options.query);
    if (report.status !== "PASS") {
      throw new EnquiryStorageError(
        "schema_not_ready",
        report.checks.filter((check) => check.status === "FAIL").map((check) => check.name),
      );
    }
    schemaReady = true;
  }
  return { ring: result.ring };
}
