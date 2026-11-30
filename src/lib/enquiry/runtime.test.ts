import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";

import { validateServerConfigAtStartup } from "@/config/validate-server-config";
import { EnquiryStorageError, openEnquiryStorage, resetEnquiryRuntimeForTests, validateEnquiryConfigAtStartup } from "@/lib/enquiry/runtime";
import { createQaWorld, type QaWorld } from "@/lib/testing/factories";

const hex = () => randomBytes(32).toString("hex");
const good = () => ({
  ENQUIRY_STORAGE_ENABLED: "true",
  ENQUIRY_DATA_KEYS: `1:${hex()}`,
  ENQUIRY_DATA_KEY_CURRENT: "1",
  ENQUIRY_BLIND_INDEX_KEY: hex(),
});

async function codeOf(fn: () => unknown): Promise<string> {
  try {
    await fn();
  } catch (error) {
    return (error as { code?: string }).code ?? "no_code";
  }
  return "no_error";
}

describe("enquiry runtime gate: cached, fail-closed startup validation (S1-04, S1-17)", () => {
  beforeEach(() => resetEnquiryRuntimeForTests());
  afterEach(() => resetEnquiryRuntimeForTests());

  it("[TC-ENQ-061] disabled by default: startup passes with no enquiry configuration at all", () => {
    assert.equal(validateEnquiryConfigAtStartup({}), false);
    assert.equal(validateEnquiryConfigAtStartup({ ENQUIRY_STORAGE_ENABLED: "false", ENQUIRY_DATA_KEYS: "not even parsed" }), false);
  });

  it("[TC-ENQ-061] an invalid flag value or enabled storage with invalid keys stops startup, in every environment", async () => {
    for (const env of [
      { ENQUIRY_STORAGE_ENABLED: "True" },
      { ENQUIRY_STORAGE_ENABLED: "1" },
      { ENQUIRY_STORAGE_ENABLED: "true" }, // enabled, nothing else
      { ...good(), ENQUIRY_DATA_KEYS: "1:short" },
      { ...good(), ENQUIRY_DATA_KEY_CURRENT: "9" },
      { ...good(), ENQUIRY_BLIND_INDEX_KEY: undefined },
    ]) {
      resetEnquiryRuntimeForTests();
      assert.notEqual(await codeOf(() => validateEnquiryConfigAtStartup(env)), "no_error", JSON.stringify(Object.keys(env)));
    }
    resetEnquiryRuntimeForTests();
    assert.equal(validateEnquiryConfigAtStartup(good()), true);
  });

  it("[TC-ENQ-061] the result is cached: a failure is remembered (not retried into success) and a success is not re-read", async () => {
    const first = await codeOf(() => validateEnquiryConfigAtStartup({ ENQUIRY_STORAGE_ENABLED: "true" }));
    assert.equal(first, "data_keys_missing");
    // even with a now-valid environment the cached failure stands until the process restarts
    assert.equal(await codeOf(() => validateEnquiryConfigAtStartup(good())), "data_keys_missing");
    resetEnquiryRuntimeForTests();
    assert.equal(validateEnquiryConfigAtStartup(good()), true);
    assert.equal(validateEnquiryConfigAtStartup({ ENQUIRY_STORAGE_ENABLED: "true" }), true, "success cached");
  });

  it("[TC-ENQ-061] the real server startup validator calls the enquiry gate and throws for an invalid configuration", async () => {
    const saved = { flag: process.env.ENQUIRY_STORAGE_ENABLED, keys: process.env.ENQUIRY_DATA_KEYS };
    try {
      process.env.ENQUIRY_STORAGE_ENABLED = "true";
      delete process.env.ENQUIRY_DATA_KEYS;
      resetEnquiryRuntimeForTests();
      assert.equal(await codeOf(() => validateServerConfigAtStartup()), "data_keys_missing");
      process.env.ENQUIRY_STORAGE_ENABLED = "yes";
      resetEnquiryRuntimeForTests();
      assert.equal(await codeOf(() => validateServerConfigAtStartup()), "flag_invalid");
    } finally {
      if (saved.flag === undefined) delete process.env.ENQUIRY_STORAGE_ENABLED;
      else process.env.ENQUIRY_STORAGE_ENABLED = saved.flag;
      if (saved.keys === undefined) delete process.env.ENQUIRY_DATA_KEYS;
      else process.env.ENQUIRY_DATA_KEYS = saved.keys;
      resetEnquiryRuntimeForTests();
    }
    assert.match(readFileSync("src/instrumentation.ts", "utf8"), /validateServerConfigAtStartup\(\)/);
    assert.match(readFileSync("src/config/validate-server-config.ts", "utf8"), /validateEnquiryConfigAtStartup\(\)/);
  });
});

describe("enquiry runtime gate: enabled storage requires its schema (S1-04)", () => {
  let world: QaWorld | undefined;
  beforeEach(() => resetEnquiryRuntimeForTests());
  afterEach(async () => {
    resetEnquiryRuntimeForTests();
    await world?.close();
    world = undefined;
  });

  const queryOf = (w: QaWorld) => {
    const client = (w.ctx.db as unknown as { $client: { query: (t: string) => Promise<{ rows: Record<string, unknown>[] }> } }).$client;
    return async (text: string) => (await client.query(text)).rows;
  };

  it("[TC-ENQ-061] disabled or misconfigured storage never opens, and the error is distinguishable and key-free", async () => {
    world = await createQaWorld();
    const query = queryOf(world);
    assert.equal(await codeOf(() => openEnquiryStorage({ query, env: {} })), "disabled");
    resetEnquiryRuntimeForTests();
    const error = await openEnquiryStorage({ query, env: { ENQUIRY_STORAGE_ENABLED: "true" } }).catch((e) => e);
    assert.ok(error instanceof EnquiryStorageError);
    assert.equal(error.code, "config_invalid");
    assert.equal(await codeOf(() => openEnquiryStorage({ query, env: good() })), "config_invalid", "cached failure");
  });

  it("[TC-ENQ-061] enabled storage with a valid configuration but a missing or damaged schema is refused, with the failed checks named", async () => {
    world = await createQaWorld();
    const query = queryOf(world);
    const client = (world.ctx.db as unknown as { $client: { exec: (s: string) => Promise<unknown> } }).$client;
    const env = good();

    // a disabled guard trigger is a schema that is "present" by name but not safe
    await client.exec("ALTER TABLE enquiry_activities DISABLE TRIGGER enquiry_activities_no_update");
    const damaged = await openEnquiryStorage({ query, env }).catch((e) => e);
    assert.ok(damaged instanceof EnquiryStorageError);
    assert.equal(damaged.code, "schema_not_ready");
    assert.deepEqual(damaged.failedChecks, ["trigger-enabled:enquiry_activities_no_update"]);
    await client.exec("ALTER TABLE enquiry_activities ENABLE TRIGGER enquiry_activities_no_update");

    // missing migration 0009 entirely
    resetEnquiryRuntimeForTests();
    await client.exec(readFileSync("drizzle/0009_enquiry_core.down.sql", "utf8"));
    const missing = await openEnquiryStorage({ query, env: good() }).catch((e) => e);
    assert.equal(missing.code, "schema_not_ready");
    assert.ok(missing.failedChecks.includes("table:enquiries"));
  });

  it("[TC-ENQ-061] with a valid schema it opens, returns the validated keyring, and verifies the schema only once", async () => {
    world = await createQaWorld();
    const base = queryOf(world);
    let calls = 0;
    const query = async (text: string) => {
      calls++;
      return base(text);
    };
    const opened = await openEnquiryStorage({ query, env: good() });
    assert.equal(opened.ring.enabled, true);
    const afterFirst = calls;
    assert.ok(afterFirst > 0);
    await openEnquiryStorage({ query, env: good() });
    assert.equal(calls, afterFirst, "schema not re-verified on every call");
  });
});
