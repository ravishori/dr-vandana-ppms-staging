import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

import type { EnquiryKeyring } from "@/lib/enquiry/config";
import { isValidEmail, normalizeEmail, normalizeMobile } from "@/lib/identity/normalize";

/**
 * Field-level encryption for enquiry data (design section 4).
 *
 * Envelope:  v2.<keyVersion>.<iv>.<tag>.<ciphertext>   (base64url parts; 96-bit random IV; 128-bit tag)
 * AAD:       table, column, public id and key version, so a ciphertext cannot be moved to another record, column or
 *            key version. The existing MFA format (`v1.`) and key are not touched or used here.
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
};

const ENVELOPE = /^v2\.([1-9][0-9]{0,4})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]+)$/;
const COLUMN = /^[a-z][a-z0-9_]{0,62}_ct$/;
const PUBLIC_ID = /^(ENQ|REQ)-[2-9A-HJKMNP-Z]{8}$/;
const MAX_PLAINTEXT_BYTES = 8000;
const SEPARATOR = String.fromCharCode(0);

function aad(binding: FieldBinding, keyVersion: number): Buffer {
  if (!COLUMN.test(binding.column) || !PUBLIC_ID.test(binding.publicId)) {
    throw new EnquiryCryptoError("invalid_binding");
  }
  return Buffer.from(
    ["ppms-enquiry-v2", binding.table, binding.column, binding.publicId, String(keyVersion)].join(SEPARATOR),
    "utf8",
  );
}

function enabled(ring: EnquiryKeyring) {
  if (!ring.enabled) throw new EnquiryCryptoError("storage_disabled");
  return ring;
}

export function encryptField(ring: EnquiryKeyring, binding: FieldBinding, plaintext: string): string {
  const active = enabled(ring);
  if (plaintext === "" || Buffer.byteLength(plaintext, "utf8") > MAX_PLAINTEXT_BYTES) {
    throw new EnquiryCryptoError("invalid_plaintext");
  }
  const version = active.currentVersion;
  const key = active.dataKeys.get(version);
  if (!key) throw new EnquiryCryptoError("unknown_key_version");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(aad(binding, version));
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
  const key = active.dataKeys.get(version);
  if (!key) throw new EnquiryCryptoError("unknown_key_version");
  const iv = Buffer.from(match[2], "base64url");
  const tag = Buffer.from(match[3], "base64url");
  const body = Buffer.from(match[4], "base64url");
  if (iv.length !== 12 || tag.length !== 16 || body.length === 0) throw new EnquiryCryptoError("malformed_envelope");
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

function blindIndex(ring: EnquiryKeyring, kind: "mobile" | "email", normalized: string): string {
  const active = enabled(ring);
  return createHmac("sha256", active.blindIndexKey)
    .update(`ppms-enquiry-bidx-v1|${kind}|${normalized}`, "utf8")
    .digest("hex");
}

/** Normalises with the identity module's rules, then HMACs. Returns null for an unusable number. */
export function mobileBlindIndex(ring: EnquiryKeyring, mobile: string): string | null {
  const normalized = normalizeMobile(mobile);
  return normalized ? blindIndex(ring, "mobile", normalized) : null;
}

export function emailBlindIndex(ring: EnquiryKeyring, email: string): string | null {
  if (!isValidEmail(email)) return null;
  return blindIndex(ring, "email", normalizeEmail(email));
}

/** Server-side hash of the client's idempotency key. The key is random and high-entropy; no secret is involved. */
export function hashIdempotencyKey(key: string): string {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new EnquiryCryptoError("invalid_input");
  return createHash("sha256").update(`ppms-enquiry-idem-v1|${key}`, "utf8").digest("hex");
}
