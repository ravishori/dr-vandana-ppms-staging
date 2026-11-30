import { createSecretKey, timingSafeEqual, type KeyObject } from "node:crypto";

import { tryDecodeMfaKey } from "@/lib/identity/crypto";

/**
 * Enquiry key configuration (design section 4). Separate secrets, never derived from each other and never the MFA key:
 *   ENQUIRY_DATA_KEYS             "1:<key>,2:<key>"  versioned 32-byte AES keys
 *   ENQUIRY_DATA_KEY_CURRENT      the version used for new writes
 *   ENQUIRY_BLIND_INDEX_KEY       one 32-byte HMAC key (version 1) - shorthand when no rotation is in progress
 *   ENQUIRY_BLIND_INDEX_KEYS      "1:<key>,2:<key>"  versioned blind-index keys (dual-index rotation window)
 *   ENQUIRY_BLIND_INDEX_KEY_CURRENT  version used for new indexes (required with ENQUIRY_BLIND_INDEX_KEYS)
 *   ENQUIRY_STORAGE_ENABLED       exactly "true" or "false" (unset means false); any other value is an error
 * Key formats: 64 hex characters, or canonical standard/URL-safe base64 of exactly 32 bytes.
 *
 * Storage disabled: nothing else is required. Enabled: anything missing, malformed, weak, duplicated, ambiguous or
 * equal to MFA_ENCRYPTION_KEY (read from the same environment, decoded with the MFA cipher's own rules) throws.
 * Errors carry a fixed code only, never a key, a fragment or a variable value.
 *
 * Keys are held as opaque KeyObjects inside private fields: JSON.stringify, util.inspect and error reports show only a
 * fixed label.
 */
export type EnquiryConfigErrorCode =
  | "flag_invalid"
  | "data_keys_missing"
  | "data_keys_malformed"
  | "data_key_weak"
  | "data_key_duplicate"
  | "current_version_missing"
  | "current_version_unknown"
  | "blind_key_missing"
  | "blind_key_ambiguous"
  | "blind_keys_malformed"
  | "blind_key_weak"
  | "blind_key_duplicate"
  | "blind_current_missing"
  | "blind_current_unknown"
  | "key_reuse";

export class EnquiryConfigError extends Error {
  readonly code: EnquiryConfigErrorCode;
  constructor(code: EnquiryConfigErrorCode) {
    super(`Enquiry key configuration invalid: ${code}`);
    this.name = "EnquiryConfigError";
    this.code = code;
  }
}

const INSPECT = Symbol.for("nodejs.util.inspect.custom");

export class EnquiryKeyring {
  readonly enabled: boolean;
  readonly #currentData: number;
  readonly #currentBlind: number;
  readonly #data: ReadonlyMap<number, KeyObject>;
  readonly #blind: ReadonlyMap<number, KeyObject>;

  private constructor(
    enabled: boolean,
    currentData: number,
    currentBlind: number,
    data: ReadonlyMap<number, KeyObject>,
    blind: ReadonlyMap<number, KeyObject>,
  ) {
    this.enabled = enabled;
    this.#currentData = currentData;
    this.#currentBlind = currentBlind;
    this.#data = data;
    this.#blind = blind;
  }

  static disabled(): EnquiryKeyring {
    return new EnquiryKeyring(false, 0, 0, new Map(), new Map());
  }

  /** @internal use loadEnquiryKeyring */
  static create(currentData: number, currentBlind: number, data: Map<number, KeyObject>, blind: Map<number, KeyObject>) {
    return new EnquiryKeyring(true, currentData, currentBlind, data, blind);
  }

  get currentDataVersion(): number {
    return this.#currentData;
  }
  get currentBlindIndexVersion(): number {
    return this.#currentBlind;
  }
  dataKey(version: number): KeyObject | undefined {
    return this.#data.get(version);
  }
  blindIndexKey(version: number): KeyObject | undefined {
    return this.#blind.get(version);
  }
  blindIndexVersions(): number[] {
    return [...this.#blind.keys()].sort((a, b) => a - b);
  }

  toJSON(): string {
    return this.enabled ? "[EnquiryKeyring enabled]" : "[EnquiryKeyring disabled]";
  }
  toString(): string {
    return this.toJSON();
  }
  [INSPECT](): string {
    return this.toJSON();
  }
}

const MAX_VERSION = 32767; // smallint column

function decodeKey(text: string): Buffer | null {
  const value = text.trim();
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, "hex");
  const standard = /^[A-Za-z0-9+/]{43}=$/.test(value);
  const urlSafe = /^[A-Za-z0-9_-]{43}$/.test(value);
  if (!standard && !urlSafe) return null;
  const bytes = Buffer.from(value, standard ? "base64" : "base64url");
  if (bytes.length !== 32) return null;
  // Canonical only: the re-encoded value must equal the input (rejects non-zero padding bits).
  const again = standard ? bytes.toString("base64") : bytes.toString("base64url");
  return again === value ? bytes : null;
}

function isWeak(bytes: Buffer): boolean {
  // Rejects all-zero, repeated-byte and trivially patterned keys; random 32-byte keys have far more distinct values.
  return new Set(bytes).size < 12;
}

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export type EnquiryEnv = Record<string, string | undefined>;

/** Unset or "false" is off, "true" is on; any other value is a configuration error (it never silently disables). */
export function isEnquiryStorageEnabled(env: EnquiryEnv = process.env): boolean {
  const value = env.ENQUIRY_STORAGE_ENABLED;
  if (value === undefined || value === "" || value === "false") return false;
  if (value === "true") return true;
  throw new EnquiryConfigError("flag_invalid");
}

type Parsed = { versions: Map<number, Buffer> };

function parseVersioned(raw: string, malformed: EnquiryConfigErrorCode, weak: EnquiryConfigErrorCode, duplicate: EnquiryConfigErrorCode): Parsed {
  const versions = new Map<number, Buffer>();
  for (const entry of raw.split(",")) {
    const separator = entry.indexOf(":");
    if (separator < 1) throw new EnquiryConfigError(malformed);
    const versionText = entry.slice(0, separator).trim();
    if (!/^[1-9][0-9]{0,4}$/.test(versionText)) throw new EnquiryConfigError(malformed);
    const version = Number(versionText);
    if (version > MAX_VERSION || versions.has(version)) throw new EnquiryConfigError(malformed);
    const key = decodeKey(entry.slice(separator + 1));
    if (!key) throw new EnquiryConfigError(malformed);
    if (isWeak(key)) throw new EnquiryConfigError(weak);
    for (const existing of versions.values()) {
      if (sameBytes(existing, key)) throw new EnquiryConfigError(duplicate);
    }
    versions.set(version, key);
  }
  return { versions };
}

function currentVersion(text: string | undefined, missing: EnquiryConfigErrorCode, unknown: EnquiryConfigErrorCode, known: Map<number, Buffer>): number {
  const trimmed = text?.trim();
  if (!trimmed) throw new EnquiryConfigError(missing);
  if (!/^[1-9][0-9]{0,4}$/.test(trimmed)) throw new EnquiryConfigError(unknown);
  const version = Number(trimmed);
  if (!known.has(version)) throw new EnquiryConfigError(unknown);
  return version;
}

const toObjects = (map: Map<number, Buffer>) => new Map([...map].map(([version, bytes]) => [version, createSecretKey(bytes)]));

/** Loads and validates the configuration. MFA key separation is enforced here, from the same environment. */
export function loadEnquiryKeyring(env: EnquiryEnv = process.env): EnquiryKeyring {
  if (!isEnquiryStorageEnabled(env)) return EnquiryKeyring.disabled();

  const rawKeys = env.ENQUIRY_DATA_KEYS;
  if (!rawKeys || rawKeys.trim() === "") throw new EnquiryConfigError("data_keys_missing");
  const data = parseVersioned(rawKeys, "data_keys_malformed", "data_key_weak", "data_key_duplicate").versions;
  const dataCurrent = currentVersion(env.ENQUIRY_DATA_KEY_CURRENT, "current_version_missing", "current_version_unknown", data);

  const single = env.ENQUIRY_BLIND_INDEX_KEY;
  const multi = env.ENQUIRY_BLIND_INDEX_KEYS;
  const hasSingle = single !== undefined && single.trim() !== "";
  const hasMulti = multi !== undefined && multi.trim() !== "";
  if (hasSingle && hasMulti) throw new EnquiryConfigError("blind_key_ambiguous");
  if (!hasSingle && !hasMulti) throw new EnquiryConfigError("blind_key_missing");
  let blind: Map<number, Buffer>;
  let blindCurrent: number;
  if (hasMulti) {
    blind = parseVersioned(multi as string, "blind_keys_malformed", "blind_key_weak", "blind_key_duplicate").versions;
    blindCurrent = currentVersion(env.ENQUIRY_BLIND_INDEX_KEY_CURRENT, "blind_current_missing", "blind_current_unknown", blind);
  } else {
    const key = decodeKey(single as string);
    if (!key) throw new EnquiryConfigError("blind_keys_malformed");
    if (isWeak(key)) throw new EnquiryConfigError("blind_key_weak");
    blind = new Map([[1, key]]);
    blindCurrent = 1;
  }

  const everyEnquiryKey = [...data.values(), ...blind.values()];
  for (const blindKey of blind.values()) {
    for (const dataKey of data.values()) {
      if (sameBytes(dataKey, blindKey)) throw new EnquiryConfigError("key_reuse");
    }
  }
  const mfa = tryDecodeMfaKey(env.MFA_ENCRYPTION_KEY);
  if (mfa && everyEnquiryKey.some((key) => sameBytes(key, mfa))) throw new EnquiryConfigError("key_reuse");

  return EnquiryKeyring.create(dataCurrent, blindCurrent, toObjects(data), toObjects(blind));
}
