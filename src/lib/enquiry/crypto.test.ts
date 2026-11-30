import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import type { EnquiryKeyring } from "@/lib/enquiry/config";
import {
  assertBlindIndexVersionKnown,
  blindIndexLookup,
  blindIndexVersionStatus,
  buildRecordBlindIndexes,
  decryptField,
  emailBlindIndex,
  emailBlindIndexes,
  encryptField,
  encryptedKeyVersion,
  evaluateIdempotentReplay,
  hashIdempotencyKey,
  mobileBlindIndex,
  mobileBlindIndexes,
  requestFingerprint,
  EnquiryCryptoError,
  type FieldBinding,
} from "@/lib/enquiry/crypto";
import { createTestEnquiryKeyring } from "@/lib/enquiry/test-support";

// Synthetic keys, generated per run. None is ever written down or reused outside tests.
const hex = () => randomBytes(32).toString("hex");
const ring = (extra: Record<string, string | undefined> = {}) => createTestEnquiryKeyring(extra);
const bind: FieldBinding = { table: "enquiries", column: "full_name_ct", publicId: "ENQ-ABCD2345" };

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code ?? "no_code";
  }
  return "no_error";
}

function flip(envelope: string, part: 2 | 3 | 4): string {
  const pieces = envelope.split(".");
  const original = pieces[part];
  pieces[part] = (original[0] === "A" ? "B" : "A") + original.slice(1);
  return pieces.join(".");
}

describe("enquiry field encryption (AES-256-GCM, v2 envelope)", () => {
  it("[TC-ENQ-044] round-trips text, including unicode, and uses the v2 envelope with the current key version", () => {
    const r = ring();
    for (const text of ["Asha Verma", "आशा वर्मा", "a".repeat(5000), "line1\nline2 \"quoted\" <b>x</b>"]) {
      const sealed = encryptField(r, bind, text);
      assert.match(sealed, /^v2\.1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/);
      assert.equal(decryptField(r, bind, sealed), text);
      assert.equal(encryptedKeyVersion(sealed), 1);
    }
  });

  it("[TC-ENQ-044] repeated encryption of identical plaintext gives different ciphertext and a fresh IV every time", () => {
    const r = ring();
    const seen = new Set<string>();
    const ivs = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const sealed = encryptField(r, bind, "same value");
      seen.add(sealed);
      ivs.add(sealed.split(".")[2]);
    }
    assert.equal(seen.size, 50);
    assert.equal(ivs.size, 50);
  });

  it("[TC-ENQ-045] refuses tampering with the tag, the IV or the ciphertext, identically", () => {
    const r = ring();
    const sealed = encryptField(r, bind, "Asha Verma");
    assert.equal(codeOf(() => decryptField(r, bind, flip(sealed, 3))), "decrypt_failed", "tag");
    assert.equal(codeOf(() => decryptField(r, bind, flip(sealed, 2))), "decrypt_failed", "iv");
    assert.equal(codeOf(() => decryptField(r, bind, flip(sealed, 4))), "decrypt_failed", "ciphertext");
  });

  it("[TC-ENQ-045] refuses truncated, extended and malformed envelopes", () => {
    const r = ring();
    const sealed = encryptField(r, bind, "Asha Verma");
    const parts = sealed.split(".");
    for (const broken of [
      parts.slice(0, 4).join("."),
      `${sealed}.extra`,
      "",
      "v1.abc.def.ghi",
      sealed.replace(/^v2/, "v3"),
      [parts[0], parts[1], parts[2].slice(1), parts[3], parts[4]].join("."),
    ]) {
      assert.equal(codeOf(() => decryptField(r, bind, broken)), "malformed_envelope");
    }
  });

  it("[TC-ENQ-067] rejects non-canonical base64url spellings of the tag, IV and ciphertext (S1-10)", () => {
    const r = ring();
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const sealed = encryptField(r, bind, "Asha Verma");
    const parts = sealed.split(".");
    let accepted = 0;
    for (const index of [2, 3, 4]) {
      const original = parts[index];
      for (const ch of alphabet) {
        const variant = original.slice(0, -1) + ch;
        if (variant === original) continue;
        const candidate = [...parts];
        candidate[index] = variant;
        try {
          decryptField(r, bind, candidate.join("."));
          accepted++;
        } catch {
          /* rejected, as required */
        }
      }
    }
    assert.equal(accepted, 0, "no alternative spelling of any part may decrypt");
    assert.equal(decryptField(r, bind, sealed), "Asha Verma", "the canonical envelope still decrypts");
  });

  it("[TC-ENQ-046] a wrong key cannot decrypt (same version number, different key material)", () => {
    const sealed = encryptField(ring(), bind, "Asha Verma");
    assert.equal(codeOf(() => decryptField(ring(), bind, sealed)), "decrypt_failed");
  });

  it("[TC-ENQ-046] wrong associated data fails: other table, column, record or key version", () => {
    const keys = `1:${hex()},2:${hex()}`;
    const r = ring({ ENQUIRY_DATA_KEYS: keys, ENQUIRY_DATA_KEY_CURRENT: "2" });
    const sealed = encryptField(r, bind, "Asha Verma");
    assert.equal(codeOf(() => decryptField(r, { ...bind, column: "mobile_ct" }, sealed)), "decrypt_failed");
    assert.equal(codeOf(() => decryptField(r, { ...bind, table: "appointment_requests" }, sealed)), "decrypt_failed");
    assert.equal(codeOf(() => decryptField(r, { ...bind, publicId: "ENQ-ZZZZ2345" }, sealed)), "decrypt_failed");
    assert.equal(codeOf(() => decryptField(r, bind, sealed.replace(/^v2\.2\./, "v2.1."))), "decrypt_failed", "relabelled version");
  });

  it("[TC-ENQ-046] an unknown or retired key version is refused; old versions stay readable while still configured", () => {
    const oldKey = hex();
    const both = ring({ ENQUIRY_DATA_KEYS: `1:${oldKey},2:${hex()}`, ENQUIRY_DATA_KEY_CURRENT: "1" });
    const sealedV1 = encryptField(both, bind, "legacy");
    const rotated = ring({ ENQUIRY_DATA_KEYS: `1:${oldKey},2:${hex()}`, ENQUIRY_DATA_KEY_CURRENT: "2" });
    assert.equal(decryptField(rotated, bind, sealedV1), "legacy", "old version still configured");
    const retired = ring({ ENQUIRY_DATA_KEYS: `2:${hex()}`, ENQUIRY_DATA_KEY_CURRENT: "2" });
    assert.equal(codeOf(() => decryptField(retired, bind, sealedV1)), "unknown_key_version");
    assert.equal(codeOf(() => decryptField(ring(), bind, sealedV1.replace(/^v2\.1\./, "v2.9."))), "unknown_key_version");
  });

  it("[TC-ENQ-044] refuses invalid bindings and plaintext, and works only when storage is enabled", () => {
    const r = ring();
    assert.equal(codeOf(() => encryptField(r, { ...bind, column: "full_name" }, "x")), "invalid_binding");
    assert.equal(codeOf(() => encryptField(r, { ...bind, publicId: "ENQ-abc" }, "x")), "invalid_binding");
    assert.equal(codeOf(() => encryptField(r, { ...bind, table: "users" as never }, "x")), "invalid_binding");
    assert.equal(codeOf(() => encryptField(r, { ...bind, recordId: randomUUID() }, "x")), "invalid_binding", "recordId forbidden outside activities");
    assert.equal(codeOf(() => encryptField(r, bind, "")), "invalid_plaintext");
    assert.equal(codeOf(() => encryptField(r, bind, "x".repeat(8001))), "invalid_plaintext");
    const off = ring({ ENQUIRY_STORAGE_ENABLED: "false" });
    assert.equal(codeOf(() => encryptField(off, bind, "x")), "storage_disabled");
    assert.equal(codeOf(() => decryptField(off, bind, "v2.1.a.b.c")), "storage_disabled");
  });

  it("[TC-ENQ-044] errors and ciphertext never contain plaintext or key material", () => {
    const keyText = hex();
    const r = ring({ ENQUIRY_DATA_KEYS: `1:${keyText}`, ENQUIRY_DATA_KEY_CURRENT: "1" });
    const secret = "Confidential Person Name";
    const sealed = encryptField(r, bind, secret);
    assert.ok(!sealed.includes(secret) && !sealed.includes(Buffer.from(secret).toString("base64url")));
    try {
      decryptField(r, { ...bind, column: "mobile_ct" }, sealed);
      assert.fail("expected failure");
    } catch (error) {
      const text = `${(error as Error).message}${(error as Error).stack ?? ""}${JSON.stringify(error)}`;
      assert.ok(!text.includes(keyText) && !text.includes(secret));
      assert.ok(error instanceof EnquiryCryptoError);
    }
  });
});

describe("activity-specific encryption binding", () => {
  const parentId = "ENQ-ABCD2345";
  const activityBinding = (recordId: string, publicId = parentId, table: FieldBinding["table"] = "enquiry_activities"): FieldBinding => ({
    table,
    column: "note_ct",
    publicId,
    recordId,
  });

  it("[TC-ENQ-058] a note decrypts only under its own activity id; another activity of the same parent is refused (S1-01)", () => {
    const r = ring();
    const a = randomUUID();
    const b = randomUUID();
    const sealedA = encryptField(r, activityBinding(a), "note A");
    const sealedB = encryptField(r, activityBinding(b), "note B");
    assert.equal(decryptField(r, activityBinding(a), sealedA), "note A");
    assert.equal(decryptField(r, activityBinding(b), sealedB), "note B");
    assert.equal(codeOf(() => decryptField(r, activityBinding(b), sealedA)), "decrypt_failed", "A's ciphertext under B's id");
    assert.equal(codeOf(() => decryptField(r, activityBinding(a), sealedB)), "decrypt_failed", "B's ciphertext under A's id");
  });

  it("[TC-ENQ-058] the same holds for appointment-request activities, and across parents", () => {
    const r = ring();
    const a = randomUUID();
    const b = randomUUID();
    const reqParent = "REQ-ABCD2345";
    const sealedA = encryptField(r, activityBinding(a, reqParent), "request note A");
    const sealedB = encryptField(r, activityBinding(b, reqParent), "request note B");
    assert.equal(decryptField(r, activityBinding(a, reqParent), sealedA), "request note A");
    assert.equal(codeOf(() => decryptField(r, activityBinding(b, reqParent), sealedA)), "decrypt_failed");
    assert.equal(codeOf(() => decryptField(r, activityBinding(a, reqParent), sealedB)), "decrypt_failed");
    // same activity id but another parent record, or an enquiry parent instead of a request parent
    assert.equal(codeOf(() => decryptField(r, activityBinding(a, "REQ-ZZZZ2345"), sealedA)), "decrypt_failed");
    assert.equal(codeOf(() => decryptField(r, activityBinding(a, parentId), sealedA)), "decrypt_failed");
  });

  it("[TC-ENQ-058] an activity binding needs a well-formed activity UUID and an activity ciphertext cannot be read as a record field", () => {
    const r = ring();
    assert.equal(codeOf(() => encryptField(r, { table: "enquiry_activities", column: "note_ct", publicId: parentId }, "x")), "invalid_binding");
    assert.equal(codeOf(() => encryptField(r, activityBinding("not-a-uuid"), "x")), "invalid_binding");
    const sealed = encryptField(r, activityBinding(randomUUID()), "note");
    assert.equal(codeOf(() => decryptField(r, { table: "enquiries", column: "note_ct", publicId: parentId }, sealed)), "decrypt_failed");
  });
});

describe("blind indexes", () => {
  it("[TC-ENQ-047] are deterministic, 64 hex characters, keyed and domain-separated", () => {
    const r = ring();
    const a = mobileBlindIndex(r, "9876543210");
    assert.match(a ?? "", /^[0-9a-f]{64}$/);
    assert.equal(a, mobileBlindIndex(r, "9876543210"));
    assert.notEqual(a, mobileBlindIndex(r, "9876543211"));
    assert.notEqual(a, mobileBlindIndex(ring(), "9876543210"), "another blind key gives another index");
    assert.notEqual(emailBlindIndex(r, "a@example.test"), mobileBlindIndex(r, "9876543210"));
  });

  it("[TC-ENQ-047] normalise mobile numbers: spacing, punctuation, country code and leading zero give one value", () => {
    const r = ring();
    const base = mobileBlindIndex(r, "9876543210");
    for (const variant of ["+91 98765 43210", "98765-43210", "09876543210", "+919876543210", " (+91) 9876 543210 ", "919876543210"]) {
      assert.equal(mobileBlindIndex(r, variant), base, variant);
    }
    assert.equal(mobileBlindIndex(r, "12345"), null);
    assert.equal(mobileBlindIndex(r, "not a number"), null);
  });

  it("[TC-ENQ-047] normalise email: case and surrounding spaces give one value; invalid addresses give null", () => {
    const r = ring();
    const base = emailBlindIndex(r, "asha@example.test");
    assert.match(base ?? "", /^[0-9a-f]{64}$/);
    for (const variant of ["ASHA@Example.TEST", "  asha@example.test  "]) assert.equal(emailBlindIndex(r, variant), base);
    assert.notEqual(emailBlindIndex(r, "asha2@example.test"), base);
    assert.equal(emailBlindIndex(r, "not-an-email"), null);
  });

  it("[TC-ENQ-047] do not contain the plaintext and need an enabled keyring", () => {
    const r = ring();
    assert.ok(!(mobileBlindIndex(r, "9876543210") ?? "").includes("9876543210"));
    assert.equal(codeOf(() => mobileBlindIndex(ring({ ENQUIRY_STORAGE_ENABLED: "false" }), "9876543210")), "storage_disabled");
  });

  it("[TC-ENQ-066] dual-index rotation: lookups under every configured blind key find rows indexed under the old key (S1-08)", () => {
    const oldKey = hex();
    const newKey = hex();
    const before = ring({ ENQUIRY_BLIND_INDEX_KEY: undefined, ENQUIRY_BLIND_INDEX_KEYS: `1:${oldKey}`, ENQUIRY_BLIND_INDEX_KEY_CURRENT: "1" });
    const during = ring({ ENQUIRY_BLIND_INDEX_KEY: undefined, ENQUIRY_BLIND_INDEX_KEYS: `1:${oldKey},2:${newKey}`, ENQUIRY_BLIND_INDEX_KEY_CURRENT: "2" });
    const after = ring({ ENQUIRY_BLIND_INDEX_KEY: undefined, ENQUIRY_BLIND_INDEX_KEYS: `2:${newKey}`, ENQUIRY_BLIND_INDEX_KEY_CURRENT: "2" });

    const storedUnderV1 = mobileBlindIndex(before, "9876543210"); // a row written before the rotation
    const lookup = mobileBlindIndexes(during, "9876543210");
    assert.deepEqual(lookup.map((entry) => entry.version), [1, 2]);
    assert.ok(lookup.some((entry) => entry.version === 1 && entry.value === storedUnderV1), "old row still matches during the window");
    assert.equal(mobileBlindIndex(during, "9876543210"), lookup.find((entry) => entry.version === 2)?.value, "new writes use the current key");
    assert.notEqual(lookup[0].value, lookup[1].value);
    // after the old key is retired only new-version rows can match
    assert.deepEqual(mobileBlindIndexes(after, "9876543210").map((entry) => entry.version), [2]);
    assert.ok(!mobileBlindIndexes(after, "9876543210").some((entry) => entry.value === storedUnderV1));
    // email is versioned the same way and invalid inputs give nothing
    assert.equal(emailBlindIndexes(during, "a@example.test").length, 2);
    assert.deepEqual(emailBlindIndexes(during, "nope"), []);
    assert.deepEqual(mobileBlindIndexes(during, "123"), []);
  });
});

describe("idempotency", () => {
  it("[TC-ENQ-053] key hashing is deterministic, hex, and rejects short or unsafe keys", () => {
    const key = randomBytes(24).toString("base64url");
    assert.match(hashIdempotencyKey(key), /^[0-9a-f]{64}$/);
    assert.equal(hashIdempotencyKey(key), hashIdempotencyKey(key));
    assert.notEqual(hashIdempotencyKey(key), hashIdempotencyKey(`${key}x`));
    for (const bad of ["short", "has space has space", "x".repeat(129), ""]) {
      assert.equal(codeOf(() => hashIdempotencyKey(bad)), "invalid_input");
    }
  });

  it("[TC-ENQ-071] replay is bound to the original request fingerprint: same content replays, other content conflicts (S1-15)", () => {
    const r: EnquiryKeyring = ring();
    const original = { mobile: "+919876543210", nature: "STRESS_MANAGEMENT", name: "Synthetic Person", message: "hello" };
    const stored = requestFingerprint(r, original);
    assert.match(stored.value, /^[0-9a-f]{64}$/);
    const record = { fingerprint: stored.value, bidxKeyVersion: stored.version };

    assert.equal(evaluateIdempotentReplay(r, null, original), "NEW");
    assert.equal(evaluateIdempotentReplay(r, record, original), "REPLAY");
    assert.equal(evaluateIdempotentReplay(r, record, { ...original, message: "different" }), "CONFLICT");
    assert.equal(evaluateIdempotentReplay(r, record, { ...original, mobile: "+919876543211" }), "CONFLICT");
    // field order does not matter; extra or missing fields do
    assert.equal(evaluateIdempotentReplay(r, record, { message: "hello", name: "Synthetic Person", nature: "STRESS_MANAGEMENT", mobile: "+919876543210" }), "REPLAY");
    const fewer = Object.fromEntries(Object.entries(original).filter(([name]) => name !== "message"));
    assert.equal(evaluateIdempotentReplay(r, record, fewer), "CONFLICT");
    // a fingerprint stored under an unknown (retired) blind-index version fails closed
    assert.equal(evaluateIdempotentReplay(r, { ...record, bidxKeyVersion: 9 }, original), "CONFLICT");
    // another keyring (other key) never matches
    assert.equal(evaluateIdempotentReplay(ring(), record, original), "CONFLICT");
  });
});

describe("blind-index version integrity (S1-08)", () => {
  const keyBytes = () => randomBytes(32);
  const labelMobile = "ppms-enquiry-bidx-v1|mobile|+919876543210";
  const labelEmail = "ppms-enquiry-bidx-v1|email|asha@example.test";

  function rotatingRing(current: 1 | 2, versions: "both" | "only2" = "both") {
    const k1 = keyBytes();
    const k2 = keyBytes();
    const keys = versions === "both" ? `1:${k1.toString("hex")},2:${k2.toString("hex")}` : `2:${k2.toString("hex")}`;
    return { k1, k2, ring: ring({ ENQUIRY_BLIND_INDEX_KEY: undefined, ENQUIRY_BLIND_INDEX_KEYS: keys, ENQUIRY_BLIND_INDEX_KEY_CURRENT: String(current) }) };
  }
  const hmac = (key: Buffer, label: string) => createHmac("sha256", key).update(label, "utf8").digest("hex");
  const parts = { nature: "STRESS_MANAGEMENT", mobile: "+919876543210" };

  it("[TC-ENQ-066] the stored version is derived from the key actually used, before and after rotating the current index key", () => {
    const { k1, k2, ring: before } = rotatingRing(1);
    const a = buildRecordBlindIndexes(before, { mobile: "9876543210", email: "asha@example.test", fingerprintParts: parts });
    assert.ok(a);
    assert.equal(a.bidxKeyVersion, 1);
    assert.equal(a.mobileBidx, hmac(k1, labelMobile), "mobile index is the HMAC under key 1");
    assert.equal(a.emailBidx, hmac(k1, labelEmail));

    const sameKeysRotated = ring({
      ENQUIRY_BLIND_INDEX_KEY: undefined,
      ENQUIRY_BLIND_INDEX_KEYS: `1:${k1.toString("hex")},2:${k2.toString("hex")}`,
      ENQUIRY_BLIND_INDEX_KEY_CURRENT: "2",
    });
    const b = buildRecordBlindIndexes(sameKeysRotated, { mobile: "9876543210", email: "asha@example.test", fingerprintParts: parts });
    assert.ok(b);
    assert.equal(b.bidxKeyVersion, 2, "a write after rotation is labelled with the new version");
    assert.equal(b.mobileBidx, hmac(k2, labelMobile), "and its indexes are the HMAC under key 2");
    assert.equal(b.emailBidx, hmac(k2, labelEmail));
    assert.notEqual(a.mobileBidx, b.mobileBidx);
    assert.notEqual(a.requestFingerprint, b.requestFingerprint);
    // the fingerprint is replay-comparable under the version recorded with it, on either side of the rotation
    assert.equal(evaluateIdempotentReplay(sameKeysRotated, { fingerprint: a.requestFingerprint, bidxKeyVersion: a.bidxKeyVersion }, parts), "REPLAY");
    assert.equal(evaluateIdempotentReplay(sameKeysRotated, { fingerprint: b.requestFingerprint, bidxKeyVersion: b.bidxKeyVersion }, parts), "REPLAY");
    assert.equal(evaluateIdempotentReplay(sameKeysRotated, { fingerprint: a.requestFingerprint, bidxKeyVersion: 2 }, parts), "CONFLICT", "a mislabelled version does not match");
  });

  it("[TC-ENQ-066] unusable input yields no record, and an email is optional", () => {
    const { ring: r } = rotatingRing(2);
    assert.equal(buildRecordBlindIndexes(r, { mobile: "12345", fingerprintParts: parts }), null);
    assert.equal(buildRecordBlindIndexes(r, { mobile: "9876543210", email: "not-an-email", fingerprintParts: parts }), null);
    const noEmail = buildRecordBlindIndexes(r, { mobile: "9876543210", fingerprintParts: parts });
    assert.equal(noEmail?.emailBidx, null);
    assert.equal(buildRecordBlindIndexes(r, { mobile: "9876543210", email: "", fingerprintParts: parts })?.emailBidx, null);
  });

  it("[TC-ENQ-066] current, old-but-configured and retired versions are classified, and a retired version fails safely", () => {
    const { ring: both } = rotatingRing(2);
    assert.equal(blindIndexVersionStatus(both, 2), "CURRENT");
    assert.equal(blindIndexVersionStatus(both, 1), "OLD_CONFIGURED");
    assert.equal(blindIndexVersionStatus(both, 7), "UNKNOWN");
    assert.doesNotThrow(() => assertBlindIndexVersionKnown(both, 1));
    const { ring: retired } = rotatingRing(2, "only2");
    assert.equal(blindIndexVersionStatus(retired, 1), "UNKNOWN");
    assert.equal(codeOf(() => assertBlindIndexVersionKnown(retired, 1)), "unknown_key_version");
    assert.equal(codeOf(() => requestFingerprint(ring({ ENQUIRY_STORAGE_ENABLED: "false" }), parts)), "storage_disabled");
    assert.equal(codeOf(() => buildRecordBlindIndexes(ring({ ENQUIRY_STORAGE_ENABLED: "false" }), { mobile: "9876543210", fingerprintParts: parts })), "storage_disabled");
    assert.equal(codeOf(() => blindIndexVersionStatus(ring({ ENQUIRY_STORAGE_ENABLED: "false" }), 1)), "storage_disabled");
  });

  it("[TC-ENQ-066] the lookup predicate covers every configured version, numbers parameters from the given start and matches nothing for unusable input", () => {
    const { ring: both } = rotatingRing(2);
    const entries = mobileBlindIndexes(both, "9876543210");
    const lookup = blindIndexLookup("mobile_bidx", entries, 3);
    assert.equal(lookup.sql, "(bidx_key_version, mobile_bidx) IN (($3::smallint, $4), ($5::smallint, $6))");
    assert.deepEqual(lookup.values, [1, entries[0].value, 2, entries[1].value]);
    assert.deepEqual(blindIndexLookup("email_bidx", [], 1), { sql: "false", values: [] });
    assert.equal(blindIndexLookup("email_bidx", emailBlindIndexes(both, "a@example.test")).sql.startsWith("(bidx_key_version, email_bidx) IN ("), true);
  });
});
