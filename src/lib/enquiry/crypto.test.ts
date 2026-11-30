import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";

import { loadEnquiryKeyring, EnquiryConfigError, isEnquiryStorageEnabled, type EnquiryKeyring } from "@/lib/enquiry/config";
import {
  decryptField,
  emailBlindIndex,
  encryptField,
  encryptedKeyVersion,
  hashIdempotencyKey,
  mobileBlindIndex,
  EnquiryCryptoError,
  type FieldBinding,
} from "@/lib/enquiry/crypto";

// Synthetic keys, generated per run. None is ever written down or reused outside tests.
const k = () => randomBytes(32).toString("hex");
const env = (over: Record<string, string | undefined> = {}) => ({
  ENQUIRY_STORAGE_ENABLED: "true",
  ENQUIRY_DATA_KEYS: `1:${k()},2:${k()}`,
  ENQUIRY_DATA_KEY_CURRENT: "2",
  ENQUIRY_BLIND_INDEX_KEY: k(),
  ...over,
});
const ring = (over?: Record<string, string | undefined>) => loadEnquiryKeyring(env(over));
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
  const first = original[0] === "A" ? "B" : "A";
  pieces[part] = first + original.slice(1);
  return pieces.join(".");
}

describe("enquiry field encryption (AES-256-GCM, v2 envelope)", () => {
  it("[TC-ENQ-044] round-trips text, including unicode, and uses the v2 envelope with the current key version", () => {
    const r = ring();
    for (const text of ["Asha Verma", "आशा वर्मा", "a".repeat(5000), "line1\nline2 \"quoted\" <b>x</b>"]) {
      const sealed = encryptField(r, bind, text);
      assert.match(sealed, /^v2\.2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/);
      assert.equal(decryptField(r, bind, sealed), text);
      assert.equal(encryptedKeyVersion(sealed), 2);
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

  it("[TC-ENQ-046] a wrong key cannot decrypt (same version number, different key material)", () => {
    const sealed = encryptField(ring(), bind, "Asha Verma");
    assert.equal(codeOf(() => decryptField(ring(), bind, sealed)), "decrypt_failed");
  });

  it("[TC-ENQ-046] wrong associated data fails: other table, column, record or key version", () => {
    const r = ring();
    const sealed = encryptField(r, bind, "Asha Verma");
    assert.equal(codeOf(() => decryptField(r, { ...bind, column: "mobile_ct" }, sealed)), "decrypt_failed");
    assert.equal(codeOf(() => decryptField(r, { ...bind, table: "appointment_requests" }, sealed)), "decrypt_failed");
    assert.equal(codeOf(() => decryptField(r, { ...bind, publicId: "ENQ-ZZZZ2345" }, sealed)), "decrypt_failed");
    // Relabelling the key version in the envelope changes the AAD (and selects another key), so it cannot decrypt.
    const relabelled = sealed.replace(/^v2\.2\./, "v2.1.");
    assert.equal(codeOf(() => decryptField(r, bind, relabelled)), "decrypt_failed");
  });

  it("[TC-ENQ-046] an unknown or retired key version is refused; old versions stay readable while still configured", () => {
    const oldKey = k();
    const both = loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${oldKey},2:${k()}`, ENQUIRY_DATA_KEY_CURRENT: "1" }));
    const sealedV1 = encryptField(both, bind, "legacy");
    const rotated = loadEnquiryKeyring(
      env({ ENQUIRY_DATA_KEYS: `1:${oldKey},2:${k()}`, ENQUIRY_DATA_KEY_CURRENT: "2", ENQUIRY_BLIND_INDEX_KEY: k() }),
    );
    assert.equal(decryptField(rotated, bind, sealedV1), "legacy", "old version still configured");
    const retired = loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `2:${k()}`, ENQUIRY_DATA_KEY_CURRENT: "2" }));
    assert.equal(codeOf(() => decryptField(retired, bind, sealedV1)), "unknown_key_version");
    assert.equal(codeOf(() => decryptField(ring(), bind, sealedV1.replace(/^v2\.1\./, "v2.9."))), "unknown_key_version");
  });

  it("[TC-ENQ-044] refuses invalid bindings and plaintext, and works only when storage is enabled", () => {
    const r = ring();
    assert.equal(codeOf(() => encryptField(r, { ...bind, column: "full_name" }, "x")), "invalid_binding");
    assert.equal(codeOf(() => encryptField(r, { ...bind, publicId: "ENQ-abc" }, "x")), "invalid_binding");
    assert.equal(codeOf(() => encryptField(r, bind, "")), "invalid_plaintext");
    assert.equal(codeOf(() => encryptField(r, bind, "x".repeat(8001))), "invalid_plaintext");
    const off = loadEnquiryKeyring({});
    assert.equal(codeOf(() => encryptField(off, bind, "x")), "storage_disabled");
    assert.equal(codeOf(() => decryptField(off, bind, "v2.1.a.b.c")), "storage_disabled");
  });

  it("[TC-ENQ-044] errors and ciphertext never contain plaintext or key material", () => {
    const keyText = k();
    const r = loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${keyText}`, ENQUIRY_DATA_KEY_CURRENT: "1" }));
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

describe("[TC-ENQ-049] enquiry key configuration fails closed", () => {
  it("storage is disabled by default and needs no keys", () => {
    assert.equal(isEnquiryStorageEnabled({}), false);
    assert.equal(isEnquiryStorageEnabled({ ENQUIRY_STORAGE_ENABLED: "TRUE" }), false);
    assert.equal(isEnquiryStorageEnabled({ ENQUIRY_STORAGE_ENABLED: "1" }), false);
    assert.deepEqual(loadEnquiryKeyring({}), { enabled: false });
    assert.deepEqual(loadEnquiryKeyring({ ENQUIRY_STORAGE_ENABLED: "false", ENQUIRY_DATA_KEYS: "garbage" }), { enabled: false });
  });

  it("accepts 64-hex and 43-character base64url keys", () => {
    const b64 = randomBytes(32).toString("base64url");
    const r = loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${b64},2:${k()}`, ENQUIRY_DATA_KEY_CURRENT: "1" }));
    assert.equal(r.enabled && r.currentVersion, 1);
  });

  const cases: [string, Record<string, string | undefined>, string][] = [
    ["data keys missing", { ENQUIRY_DATA_KEYS: undefined }, "data_keys_missing"],
    ["data keys blank", { ENQUIRY_DATA_KEYS: "  " }, "data_keys_missing"],
    ["no version separator", { ENQUIRY_DATA_KEYS: k() }, "data_keys_malformed"],
    ["version zero", { ENQUIRY_DATA_KEYS: `0:${k()}`, ENQUIRY_DATA_KEY_CURRENT: "0" }, "data_keys_malformed"],
    ["version too large", { ENQUIRY_DATA_KEYS: `40000:${k()}`, ENQUIRY_DATA_KEY_CURRENT: "1" }, "data_keys_malformed"],
    ["duplicate version", { ENQUIRY_DATA_KEYS: `1:${k()},1:${k()}` }, "data_keys_malformed"],
    ["short key", { ENQUIRY_DATA_KEYS: "1:abcdef" }, "data_keys_malformed"],
    ["non-hex key", { ENQUIRY_DATA_KEYS: `1:${"z".repeat(64)}` }, "data_keys_malformed"],
    ["all-zero key", { ENQUIRY_DATA_KEYS: `1:${"0".repeat(64)}`, ENQUIRY_DATA_KEY_CURRENT: "1" }, "data_key_weak"],
    ["repeated pattern key", { ENQUIRY_DATA_KEYS: `1:${"ab".repeat(32)}`, ENQUIRY_DATA_KEY_CURRENT: "1" }, "data_key_weak"],
    ["current missing", { ENQUIRY_DATA_KEY_CURRENT: undefined }, "current_version_missing"],
    ["current not a number", { ENQUIRY_DATA_KEY_CURRENT: "latest" }, "current_version_unknown"],
    ["current not configured", { ENQUIRY_DATA_KEY_CURRENT: "7" }, "current_version_unknown"],
    ["blind key missing", { ENQUIRY_BLIND_INDEX_KEY: undefined }, "blind_key_missing"],
    ["blind key malformed", { ENQUIRY_BLIND_INDEX_KEY: "tooshort" }, "blind_key_malformed"],
    ["blind key weak", { ENQUIRY_BLIND_INDEX_KEY: "11".repeat(32) }, "blind_key_weak"],
  ];
  for (const [label, over, expected] of cases) {
    it(`refuses: ${label}`, () => {
      assert.equal(codeOf(() => loadEnquiryKeyring(env(over))), expected);
    });
  }

  it("refuses the same key bytes under two versions", () => {
    const same = k();
    assert.equal(codeOf(() => loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${same},2:${same}` }))), "data_key_duplicate");
  });

  it("configuration errors never contain key material or variable values", () => {
    const secret = k();
    try {
      loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${secret}x`, ENQUIRY_DATA_KEY_CURRENT: "1" }));
      assert.fail("expected failure");
    } catch (error) {
      assert.ok(error instanceof EnquiryConfigError);
      assert.ok(!`${(error as Error).message}${(error as Error).stack}`.includes(secret));
    }
  });
});

describe("[TC-ENQ-048] enquiry key separation", () => {
  it("the blind-index key may not equal any data key or the MFA key", () => {
    const shared = k();
    assert.equal(
      codeOf(() => loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${shared}`, ENQUIRY_DATA_KEY_CURRENT: "1", ENQUIRY_BLIND_INDEX_KEY: shared }))),
      "key_reuse",
    );
    const mfa = k();
    assert.equal(codeOf(() => loadEnquiryKeyring(env({ ENQUIRY_BLIND_INDEX_KEY: mfa }), mfa)), "key_reuse");
    assert.equal(
      codeOf(() => loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${mfa}`, ENQUIRY_DATA_KEY_CURRENT: "1" }), mfa)),
      "key_reuse",
    );
  });

  it("different keys are used for encryption and for blind indexes (no derivation between them)", () => {
    const r = ring() as Extract<EnquiryKeyring, { enabled: true }>;
    for (const key of r.dataKeys.values()) assert.notEqual(key.toString("hex"), r.blindIndexKey.toString("hex"));
    const other = ring({ ENQUIRY_DATA_KEYS: `1:${k()},2:${k()}` }) as Extract<EnquiryKeyring, { enabled: true }>;
    // Changing only the data keys must not change blind indexes derived from the (unchanged) blind key.
    const fixedBlind = k();
    const a = loadEnquiryKeyring(env({ ENQUIRY_BLIND_INDEX_KEY: fixedBlind }));
    const b = loadEnquiryKeyring(env({ ENQUIRY_BLIND_INDEX_KEY: fixedBlind }));
    assert.equal(mobileBlindIndex(a, "9876543210"), mobileBlindIndex(b, "9876543210"));
    assert.ok(other.enabled);
  });

  it("the enquiry code never imports or reads the MFA key", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/lib/enquiry/config.ts", "src/lib/enquiry/crypto.ts"]) {
      const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      assert.ok(!/MFA_ENCRYPTION_KEY|encryptSecret|decryptSecret|identity\/mfa/.test(code), file);
    }
  });
});

describe("[TC-ENQ-047] blind indexes", () => {
  it("are deterministic, 64 hex characters, keyed and domain-separated", () => {
    const r = ring();
    const a = mobileBlindIndex(r, "9876543210");
    assert.match(a ?? "", /^[0-9a-f]{64}$/);
    assert.equal(a, mobileBlindIndex(r, "9876543210"));
    assert.notEqual(a, mobileBlindIndex(r, "9876543211"));
    assert.notEqual(a, mobileBlindIndex(ring(), "9876543210"), "another blind key gives another index");
    assert.notEqual(emailBlindIndex(r, "a@example.test"), mobileBlindIndex(r, "9876543210"));
  });

  it("normalises mobile numbers: spacing, punctuation, country code and leading zero give one value", () => {
    const r = ring();
    const base = mobileBlindIndex(r, "9876543210");
    for (const variant of ["+91 98765 43210", "98765-43210", "09876543210", "+919876543210", " (+91) 9876 543210 ", "919876543210"]) {
      assert.equal(mobileBlindIndex(r, variant), base, variant);
    }
    assert.equal(mobileBlindIndex(r, "12345"), null);
    assert.equal(mobileBlindIndex(r, "not a number"), null);
  });

  it("normalises email: case and surrounding spaces give one value; invalid addresses give null", () => {
    const r = ring();
    const base = emailBlindIndex(r, "asha@example.test");
    assert.match(base ?? "", /^[0-9a-f]{64}$/);
    for (const variant of ["ASHA@Example.TEST", "  asha@example.test  "]) assert.equal(emailBlindIndex(r, variant), base);
    assert.notEqual(emailBlindIndex(r, "asha2@example.test"), base);
    assert.equal(emailBlindIndex(r, "not-an-email"), null);
  });

  it("do not contain the plaintext and need an enabled keyring", () => {
    const r = ring();
    assert.ok(!(mobileBlindIndex(r, "9876543210") ?? "").includes("9876543210"));
    assert.equal(codeOf(() => mobileBlindIndex({ enabled: false }, "9876543210")), "storage_disabled");
  });
});

describe("[TC-ENQ-053] idempotency key hashing", () => {
  it("is deterministic, hex, and rejects short or unsafe keys", () => {
    const key = randomBytes(24).toString("base64url");
    assert.match(hashIdempotencyKey(key), /^[0-9a-f]{64}$/);
    assert.equal(hashIdempotencyKey(key), hashIdempotencyKey(key));
    assert.notEqual(hashIdempotencyKey(key), hashIdempotencyKey(`${key}x`));
    for (const bad of ["short", "has space has space", "x".repeat(129), ""]) {
      assert.equal(codeOf(() => hashIdempotencyKey(bad)), "invalid_input");
    }
  });
});
