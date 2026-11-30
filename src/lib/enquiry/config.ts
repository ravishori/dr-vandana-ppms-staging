import { timingSafeEqual } from "node:crypto";

/**
 * Enquiry key configuration (design section 4). Three separate secrets, never derived from each other and never the
 * MFA key:
 *   ENQUIRY_DATA_KEYS          "1:<key>,2:<key>"  versioned 32-byte AES keys (64 hex characters or 43 base64url characters)
 *   ENQUIRY_DATA_KEY_CURRENT   the version used for new writes
 *   ENQUIRY_BLIND_INDEX_KEY    a separate 32-byte secret for HMAC-SHA-256 blind indexes
 *   ENQUIRY_STORAGE_ENABLED    "true" turns storage on; anything else (or unset) keeps it OFF
 *
 * When storage is disabled nothing is required. When enabled, missing, malformed, weak, duplicated or reused keys make
 * loading throw: the feature fails closed. Errors carry a fixed code only, never a key, a fragment or a variable value.
 */
export type EnquiryConfigErrorCode =
  | "data_keys_missing"
  | "data_keys_malformed"
  | "data_key_weak"
  | "data_key_duplicate"
  | "current_version_missing"
  | "current_version_unknown"
  | "blind_key_missing"
  | "blind_key_malformed"
  | "blind_key_weak"
  | "key_reuse";

export class EnquiryConfigError extends Error {
  readonly code: EnquiryConfigErrorCode;
  constructor(code: EnquiryConfigErrorCode) {
    super(`Enquiry key configuration invalid: ${code}`);
    this.name = "EnquiryConfigError";
    this.code = code;
  }
}

export type EnquiryKeyring =
  | { enabled: false }
  | {
      enabled: true;
      currentVersion: number;
      dataKeys: ReadonlyMap<number, Buffer>;
      blindIndexKey: Buffer;
    };

const MAX_VERSION = 32767; // smallint column

function decodeKey(text: string): Buffer | null {
  const value = text.trim();
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, "hex");
  if (/^[A-Za-z0-9_-]{43}$/.test(value)) {
    const bytes = Buffer.from(value, "base64url");
    return bytes.length === 32 ? bytes : null;
  }
  return null;
}

function isWeak(bytes: Buffer): boolean {
  // Rejects all-zero, repeated-byte and trivially patterned keys; random 32-byte keys have far more distinct values.
  return new Set(bytes).size < 12;
}

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export type EnquiryEnv = Record<string, string | undefined>;

export function isEnquiryStorageEnabled(env: EnquiryEnv = process.env): boolean {
  return env.ENQUIRY_STORAGE_ENABLED === "true";
}

/** `mfaKey` (optional) is the existing MFA key material; supplying it lets the loader refuse any reuse of it. */
export function loadEnquiryKeyring(env: EnquiryEnv = process.env, mfaKey?: string): EnquiryKeyring {
  if (!isEnquiryStorageEnabled(env)) return { enabled: false };

  const rawKeys = env.ENQUIRY_DATA_KEYS;
  if (!rawKeys || rawKeys.trim() === "") throw new EnquiryConfigError("data_keys_missing");
  const dataKeys = new Map<number, Buffer>();
  for (const entry of rawKeys.split(",")) {
    const separator = entry.indexOf(":");
    if (separator < 1) throw new EnquiryConfigError("data_keys_malformed");
    const versionText = entry.slice(0, separator).trim();
    if (!/^[1-9][0-9]{0,4}$/.test(versionText)) throw new EnquiryConfigError("data_keys_malformed");
    const version = Number(versionText);
    if (version > MAX_VERSION || dataKeys.has(version)) throw new EnquiryConfigError("data_keys_malformed");
    const key = decodeKey(entry.slice(separator + 1));
    if (!key) throw new EnquiryConfigError("data_keys_malformed");
    if (isWeak(key)) throw new EnquiryConfigError("data_key_weak");
    for (const existing of dataKeys.values()) {
      if (sameBytes(existing, key)) throw new EnquiryConfigError("data_key_duplicate");
    }
    dataKeys.set(version, key);
  }

  const currentText = env.ENQUIRY_DATA_KEY_CURRENT?.trim();
  if (!currentText) throw new EnquiryConfigError("current_version_missing");
  if (!/^[1-9][0-9]{0,4}$/.test(currentText)) throw new EnquiryConfigError("current_version_unknown");
  const currentVersion = Number(currentText);
  if (!dataKeys.has(currentVersion)) throw new EnquiryConfigError("current_version_unknown");

  const blindText = env.ENQUIRY_BLIND_INDEX_KEY;
  if (!blindText || blindText.trim() === "") throw new EnquiryConfigError("blind_key_missing");
  const blindKey = decodeKey(blindText);
  if (!blindKey) throw new EnquiryConfigError("blind_key_malformed");
  if (isWeak(blindKey)) throw new EnquiryConfigError("blind_key_weak");
  for (const key of dataKeys.values()) {
    if (sameBytes(key, blindKey)) throw new EnquiryConfigError("key_reuse");
  }
  if (mfaKey) {
    const mfa = decodeKey(mfaKey);
    if (mfa && (sameBytes(mfa, blindKey) || [...dataKeys.values()].some((key) => sameBytes(key, mfa)))) {
      throw new EnquiryConfigError("key_reuse");
    }
  }

  return { enabled: true, currentVersion, dataKeys, blindIndexKey: blindKey };
}
