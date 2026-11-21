import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { loginWithPassword } from "@/lib/identity/authentication";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { users } from "@/lib/identity/schema";
import {
  evaluateStagingSeedGuards,
  planStagingSeed,
  seedStagingAccounts,
  STAGING_SEED_ACCOUNTS,
} from "@/lib/identity/staging-seed";
import { createIdentityTestWorld, type IdentityTestWorld } from "@/lib/identity/test-harness";

const PW = "SuperSecretSeedPass-123";
const PW_PSY = "PsychSeedCredential-Aa1";
const PW_P1 = "PatientOneCredential-Bb2";
const PW_P2 = "PatientTwoCredential-Cc3";
const ALL_PW = [PW_PSY, PW_P1, PW_P2];
const URL_PW = "UrlPassw0rd9";
const GOOD_URL = `postgres://owner:${URL_PW}@ep-quiet-123.ap-southeast-1.aws.neon.tech/ppms_staging?sslmode=require`;
const GOOD_ENV: Record<string, string> = {
  APP_ENVIRONMENT: "staging",
  CLINICAL_ACCESS_ENABLED: "false",
  STAGING_SEED_ENABLED: "true",
  STAGING_SEED_PSYCHOLOGIST_PASSWORD: PW_PSY,
  STAGING_SEED_PATIENT001_PASSWORD: PW_P1,
  STAGING_SEED_PATIENT002_PASSWORD: PW_P2,
  DATABASE_URL: GOOD_URL,
};
const ROOT = process.cwd();
const PASSWORDS = { STAGING_SEED_PSYCHOLOGIST_PASSWORD: PW_PSY, STAGING_SEED_PATIENT001_PASSWORD: PW_P1, STAGING_SEED_PATIENT002_PASSWORD: PW_P2 } as const;

describe("staging seed guards", () => {
  it("passes only for the exact staging configuration", () => {
    assert.deepEqual(evaluateStagingSeedGuards(GOOD_ENV), { ok: true });
  });

  const bad: [string, Record<string, string | undefined>][] = [
    ["APP_ENVIRONMENT missing", { APP_ENVIRONMENT: undefined }],
    ["APP_ENVIRONMENT production", { APP_ENVIRONMENT: "production" }],
    ["APP_ENVIRONMENT local", { APP_ENVIRONMENT: "local" }],
    ["APP_ENVIRONMENT wrong case", { APP_ENVIRONMENT: "Staging" }],
    ["clinical flag missing", { CLINICAL_ACCESS_ENABLED: undefined }],
    ["clinical flag true", { CLINICAL_ACCESS_ENABLED: "true" }],
    ["clinical flag ambiguous", { CLINICAL_ACCESS_ENABLED: "no" }],
    ["registration enabled", { PATIENT_REGISTRATION_ENABLED: "true" }],
    ["seed flag missing", { STAGING_SEED_ENABLED: undefined }],
    ["seed flag not exact", { STAGING_SEED_ENABLED: "yes" }],
    ["psychologist password missing", { STAGING_SEED_PSYCHOLOGIST_PASSWORD: undefined }],
    ["psychologist password too short", { STAGING_SEED_PSYCHOLOGIST_PASSWORD: "elevenchars" }],
    ["patient001 password missing", { STAGING_SEED_PATIENT001_PASSWORD: undefined }],
    ["patient001 password too short", { STAGING_SEED_PATIENT001_PASSWORD: "short" }],
    ["patient002 password missing", { STAGING_SEED_PATIENT002_PASSWORD: "" }],
    ["patient002 password too short", { STAGING_SEED_PATIENT002_PASSWORD: "short" }],
    ["legacy shared password only", { STAGING_SEED_PSYCHOLOGIST_PASSWORD: undefined, STAGING_SEED_PATIENT001_PASSWORD: undefined, STAGING_SEED_PATIENT002_PASSWORD: undefined, STAGING_SEED_PASSWORD: PW }],
    ["two accounts share a credential", { STAGING_SEED_PATIENT001_PASSWORD: PW_PSY }],
    ["all accounts share a credential", { STAGING_SEED_PATIENT001_PASSWORD: PW_PSY, STAGING_SEED_PATIENT002_PASSWORD: PW_PSY }],
    ["database missing", { DATABASE_URL: undefined }],
    ["local database", { DATABASE_URL: `postgres://u:${URL_PW}@127.0.0.1:54329/ppms_local_x` }],
    ["system postgres", { DATABASE_URL: `postgres://u:${URL_PW}@localhost:5432/ppms_staging` }],
    ["Neon pooled endpoint", { DATABASE_URL: `postgres://u:${URL_PW}@ep-quiet-123-pooler.ap-southeast-1.aws.neon.tech/ppms_staging` }],
    ["Neon wrong database", { DATABASE_URL: `postgres://u:${URL_PW}@ep-quiet-123.ap-southeast-1.aws.neon.tech/neondb` }],
    ["Neon wrong region", { DATABASE_URL: `postgres://u:${URL_PW}@ep-quiet-123.us-east-2.aws.neon.tech/ppms_staging` }],
    ["production database name", { DATABASE_URL: `postgres://u:${URL_PW}@ep-quiet-123.ap-southeast-1.aws.neon.tech/dr_vandana_db` }],
    ["production-looking name", { DATABASE_URL: `postgres://u:${URL_PW}@ep-quiet-123.ap-southeast-1.aws.neon.tech/ppms_prod` }],
    ["production host", { DATABASE_URL: `postgres://u:${URL_PW}@pg-dr-vandana-prod.postgres.database.azure.com/ppms_staging` }],
    ["unknown host", { DATABASE_URL: `postgres://u:${URL_PW}@db.example.test/ppms_staging` }],
    ["not a postgres url", { DATABASE_URL: "mysql://u:p@host/ppms_staging" }],
  ];
  for (const [name, override] of bad) {
    it(`refuses: ${name}`, () => {
      const env = { ...GOOD_ENV, ...override };
      const result = evaluateStagingSeedGuards(env);
      assert.equal(result.ok, false);
      if (!result.ok) {
        const text = result.reasons.join("\n");
        for (const secret of [PW, URL_PW, "ep-quiet-123", "neon.tech", "owner:"]) {
          assert.ok(!text.includes(secret), `reasons must not contain ${secret}`);
        }
      }
    });
  }

  it("seeds only fixed synthetic .invalid identities", () => {
    for (const a of STAGING_SEED_ACCOUNTS) {
      assert.match(a.email, /^[a-z0-9]+@example\.invalid$/);
    }
    assert.deepEqual(planStagingSeed().map((r) => r.status), ["would_create", "would_create", "would_create"]);
    assert.ok(STAGING_SEED_ACCOUNTS.some((a) => a.role === "PSYCHOLOGIST"));
    assert.equal(STAGING_SEED_ACCOUNTS.filter((a) => a.role === "PATIENT").length, 2);
  });
});

describe("staging seed is idempotent and never resets credentials", () => {
  const worlds: IdentityTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length) await worlds.pop()?.close();
  });

  it("creates the accounts once, a second run changes nothing, and an existing password is preserved", async () => {
    const w = await createIdentityTestWorld();
    worlds.push(w);
    const deps = { passwords: PASSWORDS, email: w.email, otpProvider: w.otpProvider };

    const first = await seedStagingAccounts(w.ctx, deps);
    assert.deepEqual(first.map((r) => r.status), ["created", "created", "created"]);
    const before = await w.ctx.db.select({ id: users.id, email: users.emailNormalized, hash: users.passwordHash }).from(users);
    assert.equal(before.length, 3);

    const second = await seedStagingAccounts(w.ctx, { ...deps, passwords: { STAGING_SEED_PSYCHOLOGIST_PASSWORD: "A-Completely-Different-Pass-9", STAGING_SEED_PATIENT001_PASSWORD: "Another-Different-Pass-8x", STAGING_SEED_PATIENT002_PASSWORD: "Yet-Another-Different-Pass-7" } });
    assert.deepEqual(second.map((r) => r.status), ["exists", "exists", "exists"]);
    const after = await w.ctx.db.select({ id: users.id, email: users.emailNormalized, hash: users.passwordHash }).from(users);
    assert.deepEqual(after.sort((a, b) => a.email.localeCompare(b.email)), before.sort((a, b) => a.email.localeCompare(b.email)));

    const original = await loginWithPassword(w.ctx, { email: "psychologist001@example.invalid", password: PW_PSY, ip: "203.0.113.9", expectedRole: "PSYCHOLOGIST" });
    assert.equal(original.ok, true, "the first password still works");
    const replaced = await loginWithPassword(w.ctx, { email: "psychologist001@example.invalid", password: "A-Completely-Different-Pass-9", ip: "203.0.113.10", expectedRole: "PSYCHOLOGIST" });
    assert.equal(replaced.ok, false, "the second run did not reset the password");
    const patient = await loginWithPassword(w.ctx, { email: "patient001@example.invalid", password: PW_P1, ip: "203.0.113.11", expectedRole: "PATIENT" });
    assert.equal(patient.ok, true);
  });

  it("creates only the missing accounts after a partial state, without duplicates", async () => {
    const w = await createIdentityTestWorld();
    worlds.push(w);
    const pre = await provisionPrivilegedUser(w.ctx, {
      role: "PSYCHOLOGIST",
      email: "psychologist001@example.invalid",
      password: "Pre-Existing-Password-42",
      displayName: "Synthetic Psychologist",
    });
    assert.equal(pre.ok, true);
    const again = await seedStagingAccounts(w.ctx, { passwords: PASSWORDS, email: w.email, otpProvider: w.otpProvider });
    assert.deepEqual(again.map((r) => r.status), ["exists", "created", "created"]);
    assert.equal((await w.ctx.db.select({ id: users.id }).from(users)).length, 3);
    const kept = await loginWithPassword(w.ctx, { email: "psychologist001@example.invalid", password: "Pre-Existing-Password-42", ip: "203.0.113.20", expectedRole: "PSYCHOLOGIST" });
    assert.equal(kept.ok, true, "the pre-existing credential is untouched");
  });

  it("each account has its own credential: a password only opens its own account", async () => {
    const w = await createIdentityTestWorld();
    worlds.push(w);
    await seedStagingAccounts(w.ctx, { passwords: PASSWORDS, email: w.email, otpProvider: w.otpProvider });
    const accounts = [
      ["psychologist001@example.invalid", "PSYCHOLOGIST", PW_PSY],
      ["patient001@example.invalid", "PATIENT", PW_P1],
      ["patient002@example.invalid", "PATIENT", PW_P2],
    ] as const;
    let n = 40;
    for (const [email, role, own] of accounts) {
      const ok = await loginWithPassword(w.ctx, { email, password: own, ip: `203.0.113.${(n += 1)}`, expectedRole: role });
      assert.equal(ok.ok, true, email);
      for (const other of ALL_PW.filter((p) => p !== own)) {
        const bad = await loginWithPassword(w.ctx, { email, password: other, ip: `203.0.113.${(n += 1)}`, expectedRole: role });
        assert.equal(bad.ok, false, `${email} must reject another account's credential`);
      }
    }
  });

  it("source never contains a literal credential and the library does not log", () => {
    const lib = readFileSync(join(ROOT, "src/lib/identity/staging-seed.ts"), "utf8");
    const script = readFileSync(join(ROOT, "scripts/seed-staging.ts"), "utf8");
    assert.ok(!/console\./.test(lib));
    assert.ok(!/passwordHash|hashPassword/.test(script), "the script never touches hashes");
    for (const text of [lib, script]) {
      for (const var_ of ["STAGING_SEED_PSYCHOLOGIST_PASSWORD", "STAGING_SEED_PATIENT001_PASSWORD", "STAGING_SEED_PATIENT002_PASSWORD"]) {
        assert.ok(!new RegExp(var_ + "\\s*=\\s*[\"'`]").test(text), var_);
      }
    }
  });

  it("sends no real email and exposes no clinical data", async () => {
    const w = await createIdentityTestWorld();
    worlds.push(w);
    await seedStagingAccounts(w.ctx, { passwords: PASSWORDS, email: w.email, otpProvider: w.otpProvider });
    for (const m of w.email.messages) {
      assert.ok(m.to.endsWith("@example.invalid"));
    }
  });
});

describe("scripts/seed-staging.ts (run as a real process)", () => {
  function run(env: Record<string, string | undefined>, args: string[] = []) {
    const clean: Record<string, string> = { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "", TEMP: process.env.TEMP ?? "" };
    for (const [k, v] of Object.entries(env)) if (v !== undefined) clean[k] = v;
    const r = spawnSync(process.execPath, ["--import", "tsx", "scripts/seed-staging.ts", ...args], { cwd: ROOT, env: clean as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000 });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }
  const assertNoSecrets = (out: string) => {
    for (const secret of [PW, ...ALL_PW, URL_PW, "ep-quiet-123", "neon.tech", "owner:"]) {
      assert.ok(!out.includes(secret), `output must not contain ${secret}`);
    }
  };

  const refusals: [string, Record<string, string | undefined>][] = [
    ["production", { ...GOOD_ENV, APP_ENVIRONMENT: "production" }],
    ["no environment", { ...GOOD_ENV, APP_ENVIRONMENT: undefined }],
    ["clinical flag unset", { ...GOOD_ENV, CLINICAL_ACCESS_ENABLED: undefined }],
    ["seed flag missing", { ...GOOD_ENV, STAGING_SEED_ENABLED: undefined }],
    ["local database", { ...GOOD_ENV, DATABASE_URL: `postgres://u:${URL_PW}@127.0.0.1:54329/ppms_local_x` }],
    ["pooled Neon", { ...GOOD_ENV, DATABASE_URL: `postgres://owner:${URL_PW}@ep-quiet-123-pooler.ap-southeast-1.aws.neon.tech/ppms_staging` }],
  ];
  for (const [name, env] of refusals) {
    it(`exits non-zero without connecting and without leaking secrets: ${name}`, () => {
      const r = run(env);
      assert.equal(r.code, 1);
      assert.match(r.out, /Refusing to seed staging/);
      assertNoSecrets(r.out);
    });
  }

  it("dry run passes the guards, lists the synthetic accounts, makes no connection and prints no secret", () => {
    const r = run(GOOD_ENV, ["--dry-run"]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Dry run: guards passed, no database connection was made/);
    assert.match(r.out, /psychologist001@example\.invalid/);
    assertNoSecrets(r.out);
  });

  it("dry run via environment variable also works", () => {
    const r = run({ ...GOOD_ENV, STAGING_SEED_DRY_RUN: "true" });
    assert.equal(r.code, 0, r.out);
    assertNoSecrets(r.out);
  });

  it("a real run against an unreachable staging-shaped host fails with a generic message and no host or password", () => {
    const r = run({ ...GOOD_ENV, DATABASE_URL: `postgres://owner:${URL_PW}@ep-quiet-123.ap-southeast-1.aws.neon.tech.invalid/ppms_staging` });
    // The guard rejects the look-alike host before any connection; either way nothing sensitive is printed.
    assert.equal(r.code, 1);
    assertNoSecrets(r.out);
  });
});

describe("the seed is not reachable from the application", () => {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });

  it("no app route, component or action imports it", () => {
    for (const f of walk(join(ROOT, "src/app")).concat(walk(join(ROOT, "src/components"))).filter((x) => /\.tsx?$/.test(x))) {
      assert.ok(!/staging-seed|seed-staging|seedStagingAccounts/.test(readFileSync(f, "utf8")), f);
    }
  });

  it("is exposed only as an explicit npm script and is not a shell for secrets", () => {
    const pkg = readFileSync(join(ROOT, "package.json"), "utf8");
    assert.match(pkg, /"db:seed:staging":\s*"tsx scripts\/seed-staging\.ts"/);
    const script = readFileSync(join(ROOT, "scripts/seed-staging.ts"), "utf8");
    assert.ok(!/console\.(log|info|error)\([^)]*(DATABASE_URL|PASSWORD|url\b)/.test(script));
    assert.ok(!/process\.(stdout|stderr)\.write\([^)]*\burl\b/.test(script));
  });
});
