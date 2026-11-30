import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

import type { EnquiryKeyring } from "@/lib/enquiry/config";
import { isValidEmail, normalizeEmail, normalizeMobile } from "@/lib/identity/normalize";

/**
 * Field-level encryption for enquiry data (design section 4).
 *
 * Envelope:  v2.<keyVersion>.<iv>.<tag>.<ciphertext>   (canonical base64url parts; 96-bit random IV; 128-bit tag)
 * AAD:       table, column, the record's public id, the row's own UUID when the table has several rows per public id
 *            (activities), and the key version - so a ciphertext cannot be moved to another record, column, table,
 *            activity or key version. The existing MFA format (`v1.`) and key are not touched or used here.
 *
 * Errors carry a fixed code only. No error message, log line or return value contains plaintext or key material, and
 * every authentication failure (wrong key, tampering, wrong binding) is reported identically as `decrypt_failed`.
 */
export type EnquiryCryptoErrorCode =
  | "storage_disabled"
  | "invalid_binding"
  | "invalid_plaintext"
  | "malformed_envelope"
  | "unknown_key_version"
  | "decrypt_failed"
  | "invalid_input";

export class EnquiryCryptoError extends Error {
  readonly code: EnquiryCryptoErrorCode;
  constructor(code: EnquiryCryptoErrorCode) {
    super(`Enquiry cryptography failed: ${code}`);
    this.name = "EnquiryCryptoError";
    this.code = code;
  }
}

export type FieldBinding = {
  table: "enquiries" | "appointment_requests" | "enquiry_activities";
  column: string;
  /** The record's public id (ENQ-/REQ-); for activities, the parent's public id. */
  publicId: string;
  /** Required for `enquiry_activities` (the activity's own UUID); forbidden for the other tables. */
  recordId?: string;
};

const ENVELOPE = /^v2\.([1-9][0-9]{0,4})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]+)$/;
const COLUMN = /^[a-z][a-z0-9_]{0,62}_ct$/;
const PUBLIC_ID = /^(ENQ|REQ)-[2-9A-HJKMNP-Z]{8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TABLES = new Set(["enquiries", "appointment_requests", "enquiry_activities"]);
const MAX_PLAINTEXT_BYTES = 8000;
const SEPARATOR = String.fromCharCode(0);

function aad(binding: FieldBinding, keyVersion: number): Buffer {
  const perRow = binding.table === "enquiry_activities";
  if (
    !TABLES.has(binding.table) ||
    !COLUMN.test(binding.column) ||
    !PUBLIC_ID.test(binding.publicId) ||
    (perRow ? binding.recordId === undefined || !UUID.test(binding.recordId) : binding.recordId !== undefined)
  ) {
    throw new EnquiryCryptoError("invalid_binding");
  }
  return Buffer.from(
    ["ppms-enquiry-v2", binding.table, binding.column, binding.publicId, binding.recordId ?? "", String(keyVersion)].join(SEPARATOR),
    "utf8",
  );
}

function enabled(ring: EnquiryKeyring) {
  if (!ring.enabled) throw new EnquiryCryptoError("storage_disabled");
  return ring;
}

/** Decodes base64url and rejects any spelling that is not the canonical encoding of the decoded bytes. */
function canonical(part: string): Buffer | null {
  const bytes = Buffer.from(part, "base64url");
  return bytes.toString("base64url") === part ? bytes : null;
}

export function encryptField(ring: EnquiryKeyring, binding: FieldBinding, plaintext: string): string {
  const active = enabled(ring);
  if (plaintext === "" || Buffer.byteLength(plaintext, "utf8") > MAX_PLAINTEXT_BYTES) {
    throw new EnquiryCryptoError("invalid_plaintext");
  }
  const version = active.currentDataVersion;
  const key = active.dataKey(version);
  if (!key) throw new EnquiryCryptoError("unknown_key_version");
  const additional = aad(binding, version);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(additional);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2.${version}.${iv.toString("base64url")}.${tag.toString("base64url")}.${body.toString("base64url")}`;
}

export function encryptedKeyVersion(envelope: string): number {
  const match = ENVELOPE.exec(envelope);
  if (!match) throw new EnquiryCryptoError("malformed_envelope");
  return Number(match[1]);
}

export function decryptField(ring: EnquiryKeyring, binding: FieldBinding, envelope: string): string {
  const active = enabled(ring);
  const match = ENVELOPE.exec(envelope);
  if (!match) throw new EnquiryCryptoError("malformed_envelope");
  const version = Number(match[1]);
  const key = active.dataKey(version);
  if (!key) throw new EnquiryCryptoError("unknown_key_version");
  const iv = canonical(match[2]);
  const tag = canonical(match[3]);
  const body = canonical(match[4]);
  if (!iv || !tag || !body || iv.length !== 12 || tag.length !== 16 || body.length === 0) {
    throw new EnquiryCryptoError("malformed_envelope");
  }
  const additional = aad(binding, version);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    decipher.setAAD(additional);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch {
    throw new EnquiryCryptoError("decrypt_failed");
  }
}

function hmacHex(ring: EnquiryKeyring, version: number, label: string, value: string): string {
  const active = enabled(ring);
  const key = active.blindIndexKey(version);
  if (!key) throw new EnquiryCryptoError("unknown_key_version");
  return createHmac("sha256", key).update(`${label}|${value}`, "utf8").digest("hex");
}

export type VersionedHash = { version: number; value: string };

function normalizedMobile(mobile: string): string | null {
  return normalizeMobile(mobile);
}
function normalizedEmail(email: string): string | null {
  return isValidEmail(email) ? normalizeEmail(email) : null;
}

/** Blind index under the current blind-index key. Null for an unusable number. */
export function mobileBlindIndex(ring: EnquiryKeyring, mobile: string): string | null {
  const normalized = normalizedMobile(mobile);
  return normalized ? hmacHex(ring, enabled(ring).currentBlindIndexVersion, "ppms-enquiry-bidx-v1|mobile", normalized) : null;
}

export function emailBlindIndex(ring: EnquiryKeyring, email: string): string | null {
  const normalized = normalizedEmail(email);
  return normalized ? hmacHex(ring, enabled(ring).currentBlindIndexVersion, "ppms-enquiry-bidx-v1|email", normalized) : null;
}

/**
 * Dual-index lookup during a blind-index key rotation: one value per configured key version. Query with
 * `bidx_key_version = <version> AND mobile_bidx = <value>` for each pair (or `ANY`) so rows indexed under the old key
 * keep matching until the re-index job has moved every row to the current version.
 */
export function mobileBlindIndexes(ring: EnquiryKeyring, mobile: string): VersionedHash[] {
  const normalized = normalizedMobile(mobile);
  if (!normalized) return [];
  return enabled(ring)
    .blindIndexVersions()
    .map((version) => ({ version, value: hmacHex(ring, version, "ppms-enquiry-bidx-v1|mobile", normalized) }));
}

export function emailBlindIndexes(ring: EnquiryKeyring, email: string): VersionedHash[] {
  const normalized = normalizedEmail(email);
  if (!normalized) return [];
  return enabled(ring)
    .blindIndexVersions()
    .map((version) => ({ version, value: hmacHex(ring, version, "ppms-enquiry-bidx-v1|email", normalized) }));
}

/** Server-side hash of the client's idempotency key. The key is random and high-entropy; no secret is involved. */
export function hashIdempotencyKey(key: string): string {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new EnquiryCryptoError("invalid_input");
  return createHash("sha256").update(`ppms-enquiry-idem-v1|${key}`, "utf8").digest("hex");
}

function canonicalPayload(parts: Record<string, string | number | boolean | null>): string {
  return JSON.stringify(Object.keys(parts).sort().map((name) => [name, parts[name]]));
}

/**
 * Fingerprint of the normalised request content, keyed with the blind-index key under a distinct label. It is stored
 * with the record and compared when an idempotency key is seen again, so a replay returns the original response only
 * to a request with the same content; the same key with different content is a conflict that reveals nothing.
 */
export function requestFingerprint(ring: EnquiryKeyring, parts: Record<string, string | number | boolean | null>): VersionedHash {
  const version = enabled(ring).currentBlindIndexVersion;
  return { version, value: hmacHex(ring, version, "ppms-enquiry-fp-v1", canonicalPayload(parts)) };
}

export type IdempotencyDecision = "NEW" | "REPLAY" | "CONFLICT";

/** Compares a new request with the stored fingerprint of an earlier request that used the same idempotency key. */
export function evaluateIdempotentReplay(
  ring: EnquiryKeyring,
  stored: { fingerprint: string; bidxKeyVersion: number } | null,
  parts: Record<string, string | number | boolean | null>,
): IdempotencyDecision {
  if (!stored) return "NEW";
  const active = enabled(ring);
  if (!active.blindIndexKey(stored.bidxKeyVersion)) return "CONFLICT"; // fail closed: cannot prove it is the same request
  const again = hmacHex(ring, stored.bidxKeyVersion, "ppms-enquiry-fp-v1", canonicalPayload(parts));
  return again === stored.fingerprint ? "REPLAY" : "CONFLICT";
}

export type BlindIndexRecord = {
  /** The key version every value below was generated with; store it in `bidx_key_version` (it has no database default). */
  bidxKeyVersion: number;
  mobileBidx: string;
  emailBidx: string | null;
  requestFingerprint: string;
};

/**
 * All blind values of one new record, generated in a single call under the SAME current blind-index key, with the version
 * taken from that key rather than from a constant. Writing these four values together is what keeps `bidx_key_version`
 * truthful after a rotation. Returns null when the mobile number (or a supplied email) is unusable.
 */
export function buildRecordBlindIndexes(
  ring: EnquiryKeyring,
  input: { mobile: string; email?: string | null; fingerprintParts: Record<string, string | number | boolean | null> },
): BlindIndexRecord | null {
  const active = enabled(ring);
  const version = active.currentBlindIndexVersion;
  const mobile = normalizedMobile(input.mobile);
  if (!mobile) return null;
  let emailBidx: string | null = null;
  if (input.email !== undefined && input.email !== null && input.email !== "") {
    const email = normalizedEmail(input.email);
    if (!email) return null;
    emailBidx = hmacHex(ring, version, "ppms-enquiry-bidx-v1|email", email);
  }
  return {
    bidxKeyVersion: version,
    mobileBidx: hmacHex(ring, version, "ppms-enquiry-bidx-v1|mobile", mobile),
    emailBidx,
    requestFingerprint: hmacHex(ring, version, "ppms-enquiry-fp-v1", canonicalPayload(input.fingerprintParts)),
  };
}

export type BlindIndexVersionStatus = "CURRENT" | "OLD_CONFIGURED" | "UNKNOWN";

/** Where a stored row's blind-index version stands relative to the configured keys. UNKNOWN rows cannot be matched. */
export function blindIndexVersionStatus(ring: EnquiryKeyring, version: number): BlindIndexVersionStatus {
  const active = enabled(ring);
  if (version === active.currentBlindIndexVersion) return "CURRENT";
  return active.blindIndexKey(version) ? "OLD_CONFIGURED" : "UNKNOWN";
}

/** Fails safely (never silently misses): a row indexed under a retired or unknown key cannot take part in matching. */
export function assertBlindIndexVersionKnown(ring: EnquiryKeyring, version: number): void {
  if (blindIndexVersionStatus(ring, version) === "UNKNOWN") throw new EnquiryCryptoError("unknown_key_version");
}

/**
 * SQL predicate and parameters for a duplicate lookup across every configured blind-index version. `column` is a fixed
 * identifier (`mobile_bidx` or `email_bidx`); `firstParam` is the number of the first placeholder to use.
 * An empty list (unusable input) yields a predicate that matches nothing.
 */
export function blindIndexLookup(
  column: "mobile_bidx" | "email_bidx",
  entries: VersionedHash[],
  firstParam = 1,
): { sql: string; values: (string | number)[] } {
  if (entries.length === 0) return { sql: "false", values: [] };
  const values: (string | number)[] = [];
  const tuples = entries.map((entry, index) => {
    values.push(entry.version, entry.value);
    return `($${firstParam + index * 2}::smallint, $${firstParam + index * 2 + 1})`;
  });
  return { sql: `(bidx_key_version, ${column}) IN (${tuples.join(", ")})`, values };
}
