import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { describe, it } from "node:test";

import { EnquiryConfigError, isEnquiryStorageEnabled, loadEnquiryKeyring } from "@/lib/enquiry/config";
import { encryptField } from "@/lib/enquiry/crypto";

// Synthetic keys, generated per run.
const bytes = () => randomBytes(32);
const hex = () => bytes().toString("hex");
const env = (over: Record<string, string | undefined> = {}) => ({
  ENQUIRY_STORAGE_ENABLED: "true",
  ENQUIRY_DATA_KEYS: `1:${hex()},2:${hex()}`,
  ENQUIRY_DATA_KEY_CURRENT: "2",
  ENQUIRY_BLIND_INDEX_KEY: hex(),
  ...over,
});

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code ?? "no_code";
  }
  return "no_error";
}

describe("enquiry key configuration fails closed", () => {
  it("[TC-ENQ-049] storage is off by default and needs no keys", () => {
    assert.equal(isEnquiryStorageEnabled({}), false);
    assert.equal(isEnquiryStorageEnabled({ ENQUIRY_STORAGE_ENABLED: "" }), false);
    assert.equal(isEnquiryStorageEnabled({ ENQUIRY_STORAGE_ENABLED: "false" }), false);
    assert.equal(loadEnquiryKeyring({}).enabled, false);
    // keys present but storage disabled: still disabled, and the keys are not even parsed
    assert.equal(loadEnquiryKeyring({ ENQUIRY_STORAGE_ENABLED: "false", ENQUIRY_DATA_KEYS: "garbage" }).enabled, false);
    // nothing in the repository's example configuration turns it on
    assert.match(readFileSync(".env.example", "utf8"), /^ENQUIRY_STORAGE_ENABLED=false$/m);
  });

  it("[TC-ENQ-061] an invalid ENQUIRY_STORAGE_ENABLED value fails clearly instead of silently disabling (S1-17)", () => {
    for (const bad of ["True", "TRUE", "1", "yes", "on", "enabled", " true", "tru", "0"]) {
      assert.equal(codeOf(() => isEnquiryStorageEnabled({ ENQUIRY_STORAGE_ENABLED: bad })), "flag_invalid", bad);
      assert.equal(codeOf(() => loadEnquiryKeyring({ ENQUIRY_STORAGE_ENABLED: bad })), "flag_invalid", bad);
    }
    assert.equal(isEnquiryStorageEnabled({ ENQUIRY_STORAGE_ENABLED: "true" }), true);
  });

  it("[TC-ENQ-049] accepts 64-hex, canonical standard base64 and canonical base64url keys", () => {
    const k = bytes();
    const std = k.toString("base64");
    const url = bytes().toString("base64url");
    assert.equal(url.length, 43);
    assert.equal(std.length, 44);
    const ring = loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${std},2:${url}`, ENQUIRY_DATA_KEY_CURRENT: "1" }));
    assert.equal(ring.currentDataVersion, 1);
  });

  const cases: [string, Record<string, string | undefined>, string][] = [
    ["data keys missing", { ENQUIRY_DATA_KEYS: undefined }, "data_keys_missing"],
    ["data keys blank", { ENQUIRY_DATA_KEYS: "  " }, "data_keys_missing"],
    ["no version separator", { ENQUIRY_DATA_KEYS: hex() }, "data_keys_malformed"],
    ["version zero", { ENQUIRY_DATA_KEYS: `0:${hex()}`, ENQUIRY_DATA_KEY_CURRENT: "0" }, "data_keys_malformed"],
    ["version too large", { ENQUIRY_DATA_KEYS: `40000:${hex()}`, ENQUIRY_DATA_KEY_CURRENT: "1" }, "data_keys_malformed"],
    ["duplicate version", { ENQUIRY_DATA_KEYS: `1:${hex()},1:${hex()}` }, "data_keys_malformed"],
    ["short key", { ENQUIRY_DATA_KEYS: "1:abcdef" }, "data_keys_malformed"],
    ["non-hex key", { ENQUIRY_DATA_KEYS: `1:${"z".repeat(64)}` }, "data_keys_malformed"],
    ["non-canonical base64url key", { ENQUIRY_DATA_KEYS: `1:${bytes().toString("base64url").slice(0, -1)}B`, ENQUIRY_DATA_KEY_CURRENT: "1" }, "data_keys_malformed"],
    ["all-zero key", { ENQUIRY_DATA_KEYS: `1:${"0".repeat(64)}`, ENQUIRY_DATA_KEY_CURRENT: "1" }, "data_key_weak"],
    ["repeated pattern key", { ENQUIRY_DATA_KEYS: `1:${"ab".repeat(32)}`, ENQUIRY_DATA_KEY_CURRENT: "1" }, "data_key_weak"],
    ["current missing", { ENQUIRY_DATA_KEY_CURRENT: undefined }, "current_version_missing"],
    ["current not a number", { ENQUIRY_DATA_KEY_CURRENT: "latest" }, "current_version_unknown"],
    ["current not configured", { ENQUIRY_DATA_KEY_CURRENT: "7" }, "current_version_unknown"],
    ["blind key missing", { ENQUIRY_BLIND_INDEX_KEY: undefined }, "blind_key_missing"],
    ["blind key malformed", { ENQUIRY_BLIND_INDEX_KEY: "tooshort" }, "blind_keys_malformed"],
    ["blind key weak", { ENQUIRY_BLIND_INDEX_KEY: "11".repeat(32) }, "blind_key_weak"],
    ["both blind-key forms set", { ENQUIRY_BLIND_INDEX_KEYS: `1:${hex()}`, ENQUIRY_BLIND_INDEX_KEY_CURRENT: "1" }, "blind_key_ambiguous"],
    ["blind keys without current", { ENQUIRY_BLIND_INDEX_KEY: undefined, ENQUIRY_BLIND_INDEX_KEYS: `1:${hex()}` }, "blind_current_missing"],
    ["blind current unknown", { ENQUIRY_BLIND_INDEX_KEY: undefined, ENQUIRY_BLIND_INDEX_KEYS: `1:${hex()}`, ENQUIRY_BLIND_INDEX_KEY_CURRENT: "3" }, "blind_current_unknown"],
    ["blind keys malformed", { ENQUIRY_BLIND_INDEX_KEY: undefined, ENQUIRY_BLIND_INDEX_KEYS: "1:short", ENQUIRY_BLIND_INDEX_KEY_CURRENT: "1" }, "blind_keys_malformed"],
  ];
  for (const [label, over, expected] of cases) {
    it(`[TC-ENQ-049] refuses: ${label}`, () => {
      assert.equal(codeOf(() => loadEnquiryKeyring(env(over))), expected);
    });
  }

  it("[TC-ENQ-049] refuses the same key bytes under two versions (hex and base64 spellings of one key)", () => {
    const same = bytes();
    assert.equal(codeOf(() => loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${same.toString("hex")},2:${same.toString("base64")}` }))), "data_key_duplicate");
    const blind = bytes();
    assert.equal(
      codeOf(() => loadEnquiryKeyring(env({ ENQUIRY_BLIND_INDEX_KEY: undefined, ENQUIRY_BLIND_INDEX_KEYS: `1:${blind.toString("hex")},2:${blind.toString("base64url")}`, ENQUIRY_BLIND_INDEX_KEY_CURRENT: "2" }))),
      "blind_key_duplicate",
    );
  });

  it("[TC-ENQ-049] configuration errors never contain key material or variable values", () => {
    const secret = hex();
    try {
      loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${secret}x`, ENQUIRY_DATA_KEY_CURRENT: "1" }));
      assert.fail("expected failure");
    } catch (error) {
      assert.ok(error instanceof EnquiryConfigError);
      const text = `${(error as Error).message}${(error as Error).stack}${JSON.stringify(error)}`;
      assert.ok(!text.includes(secret));
    }
  });
});

describe("enquiry key separation and MFA key separation in the real loading path", () => {
  it("[TC-ENQ-048] the blind-index key may not equal any data key", () => {
    const shared = bytes();
    assert.equal(
      codeOf(() => loadEnquiryKeyring(env({ ENQUIRY_DATA_KEYS: `1:${shared.toString("hex")}`, ENQUIRY_DATA_KEY_CURRENT: "1", ENQUIRY_BLIND_INDEX_KEY: shared.toString("base64") }))),
      "key_reuse",
    );
  });

  it("[TC-ENQ-060] MFA_ENCRYPTION_KEY is read from the environment: hex and standard-base64 spellings are caught for data and blind keys (S1-03)", () => {
    const mfa = bytes();
    const spellings = [mfa.toString("hex"), mfa.toString("base64")];
    for (const mfaKey of spellings) {
      // as a blind-index key, in each spelling the enquiry loader accepts
      for (const asKey of [mfa.toString("hex"), mfa.toString("base64"), mfa.toString("base64url")]) {
        assert.equal(codeOf(() => loadEnquiryKeyring(env({ MFA_ENCRYPTION_KEY: mfaKey, ENQUIRY_BLIND_INDEX_KEY: asKey }))), "key_reuse", `blind ${asKey.length} vs mfa ${mfaKey.length}`);
        assert.equal(
          codeOf(() => loadEnquiryKeyring(env({ MFA_ENCRYPTION_KEY: mfaKey, ENQUIRY_DATA_KEYS: `1:${asKey}`, ENQUIRY_DATA_KEY_CURRENT: "1" }))),
          "key_reuse",
          `data ${asKey.length} vs mfa ${mfaKey.length}`,
        );
        assert.equal(
          codeOf(() => loadEnquiryKeyring(env({ MFA_ENCRYPTION_KEY: mfaKey, ENQUIRY_BLIND_INDEX_KEY: undefined, ENQUIRY_BLIND_INDEX_KEYS: `1:${hex()},2:${asKey}`, ENQUIRY_BLIND_INDEX_KEY_CURRENT: "1" }))),
          "key_reuse",
          "versioned blind key",
        );
      }
    }
  });

  it("[TC-ENQ-060] a distinct MFA key does not interfere, and an unusable MFA value is ignored by the enquiry loader", () => {
    assert.equal(loadEnquiryKeyring(env({ MFA_ENCRYPTION_KEY: hex() })).enabled, true);
    assert.equal(loadEnquiryKeyring(env({ MFA_ENCRYPTION_KEY: "not-a-key" })).enabled, true);
    assert.equal(loadEnquiryKeyring(env({ MFA_ENCRYPTION_KEY: undefined })).enabled, true);
    // MFA separation is only relevant when storage is enabled
    assert.equal(loadEnquiryKeyring({ MFA_ENCRYPTION_KEY: hex(), ENQUIRY_STORAGE_ENABLED: "false" }).enabled, false);
  });

  it("[TC-ENQ-048] the enquiry code does not import or call the MFA cipher (only the key decoder, to detect reuse)", () => {
    for (const file of ["src/lib/enquiry/config.ts", "src/lib/enquiry/crypto.ts", "src/lib/enquiry/runtime.ts"]) {
      const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      assert.ok(!/encryptSecret|decryptSecret|identity\/mfa["']/.test(code), file);
    }
    // MFA keeps its own format
    assert.match(readFileSync("src/lib/identity/crypto.ts", "utf8"), /return `v1\.\$\{iv\.toString\("base64url"\)\}/);
  });
});

describe("keyring opacity", () => {
  it("[TC-ENQ-059] JSON.stringify, inspect, string conversion and error reports never reveal key material (S1-02)", () => {
    const dataKey = bytes();
    const blindKey = bytes();
    const mfaLike = hex();
    const ring = loadEnquiryKeyring(
      env({
        ENQUIRY_DATA_KEYS: `1:${dataKey.toString("hex")}`,
        ENQUIRY_DATA_KEY_CURRENT: "1",
        ENQUIRY_BLIND_INDEX_KEY: blindKey.toString("hex"),
        MFA_ENCRYPTION_KEY: mfaLike,
      }),
    );
    const forms = [
      JSON.stringify(ring),
      JSON.stringify({ ring }),
      inspect(ring, { depth: 10, showHidden: true }),
      inspect({ nested: { ring } }, { depth: 10, showHidden: true }),
      String(ring),
      `${ring}`,
      inspect(ring.dataKey(1), { showHidden: true }),
      JSON.stringify(ring.dataKey(1)),
      JSON.stringify(Object.getOwnPropertyNames(ring)),
      JSON.stringify(Object.entries(ring)),
    ];
    for (const form of forms) {
      for (const secret of [dataKey, blindKey]) {
        assert.ok(!form.includes(secret.toString("hex")), "hex");
        assert.ok(!form.includes(secret.toString("base64")), "base64");
        assert.ok(!form.includes(JSON.stringify([...secret])), "byte array");
        assert.ok(!form.includes(JSON.stringify(secret.toJSON())), "Buffer json");
      }
      assert.ok(!/"type":\s*"Buffer"/.test(form));
    }
    assert.match(String(ring), /EnquiryKeyring enabled/);
    assert.equal(Object.keys(ring).join(","), "enabled", "only the flag is an own enumerable property");
    // an error raised while using the ring does not contain the keys either
    try {
      encryptField(ring, { table: "enquiries", column: "bad", publicId: "ENQ-ABCD2345" }, "x");
    } catch (error) {
      const text = `${(error as Error).stack}${JSON.stringify(error)}${inspect(error, { depth: 10 })}`;
      assert.ok(!text.includes(dataKey.toString("hex")) && !text.includes(blindKey.toString("hex")));
    }
  });

  it("[TC-ENQ-059] a disabled keyring serialises to a fixed label", () => {
    const off = loadEnquiryKeyring({});
    assert.equal(JSON.stringify(off), '"[EnquiryKeyring disabled]"');
    assert.match(inspect(off), /disabled/);
  });
});
