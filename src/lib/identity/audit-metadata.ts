/**
 * Metadata filtering for audit_logs and security_events (S2-A hardening).
 *
 * Policy (applied at every depth, through objects, arrays and arrays of arrays):
 *   - a sensitive key anywhere inside a top-level entry removes that WHOLE top-level entry (the subtree is dropped rather
 *     than partially kept, so a structure with a changed meaning is never stored);
 *   - every entry is first normalised to plain JSON (JSON.stringify then JSON.parse), so a custom toJSON() cannot introduce a
 *     key after filtering; an entry that cannot be serialised (cycle, BigInt, throwing getter) is removed;
 *   - a string longer than 500 characters anywhere inside an entry removes the whole entry (the previous limit, now recursive);
 *   - an entry nested deeper than MAX_DEPTH is removed (also stops runaway or cyclic structures);
 *   - removed values are never logged or echoed.
 * The database (audit_metadata_is_safe, migration 0011) remains the final enforcement for audit_logs; this layer only keeps
 * ordinary writers from tripping it. Two key policies exist because the database refuses a wider list for audit_logs than
 * the application ever stripped from security_events:
 *   "audit"          = the database list (password, otp, token, secret, cookie, authorization, recovery, mobile, phone,
 *                      e-mail, message, note, full name, encryption key, api key, mfa) plus the exact keys code and session
 *   "security_event" = the original application list (password, otp, token, secret, cookie, authorization, recovery)
 *                      plus the exact keys code, session, token and cookie
 */
export type MetadataPolicy = "audit" | "security_event";

export const MAX_METADATA_DEPTH = 16;
const MAX_STRING = 500;

const SECURITY_EVENT_KEYS = /(password|otp|token|secret|cookie|authorization|recovery)/i;
const AUDIT_KEYS = /(password|otp|token|secret|cookie|authorization|recovery|mobile|phone|e-?mail|message|note|full_?name|encryption_?key|api_?key|mfa)/i;
const EXACT_KEYS = new Set(["code", "session", "token", "cookie"]);

export function isSensitiveMetadataKey(key: string, policy: MetadataPolicy = "security_event"): boolean {
  if (EXACT_KEYS.has(key.toLowerCase())) return true;
  return (policy === "audit" ? AUDIT_KEYS : SECURITY_EVENT_KEYS).test(key);
}

/** True when the value (or anything inside it) would have to be removed. */
function unsafe(value: unknown, policy: MetadataPolicy, depth: number): boolean {
  if (depth > MAX_METADATA_DEPTH) return true;
  if (typeof value === "string") return value.length > MAX_STRING;
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") return true;
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => unsafe(item, policy, depth + 1));
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveMetadataKey(key, policy) || unsafe(inner, policy, depth + 1)) return true;
  }
  return false;
}

/**
 * Turns a value into the plain JSON data that will actually be stored, exactly as the database driver will serialise it
 * (custom toJSON() methods, Date, Map, undefined and function members are resolved here). Reports failure when the value
 * cannot be serialised safely (a cycle, a BigInt, a throwing getter or toJSON, or something too deep for the serialiser);
 * the caller then drops the entry. The thrown error is never inspected, so nothing from the value can reach a message or log.
 */
function toPlainJson(value: unknown): { ok: true; value: unknown } | { ok: false } {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return { ok: false };
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

export function sanitizeMetadata(
  metadata: Record<string, unknown> | undefined,
  policy: MetadataPolicy,
): Record<string, unknown> | undefined {
  if (!metadata) return undefined;
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (isSensitiveMetadataKey(key, policy)) continue;
    // normalise FIRST: filtering must see the same data that will be stored, not the pre-serialisation object
    const plain = toPlainJson(value);
    if (!plain.ok || unsafe(plain.value, policy, 1)) continue;
    safe[key] = plain.value;
  }
  return safe;
}
