import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertDestructiveTestTarget,
  evaluateDestructiveTestTarget,
  resolveDestructiveTestTarget,
} from "@/lib/identity/destructive-test-guard";

const CI_ENV = { CI: "true", GITHUB_ACTIONS: "true" };
const CI_URL = "postgres://postgres:postgres@localhost:5432/appointments";
const LOCAL_OK = "postgresql://postgres@127.0.0.1:18919/ppms_local_qa";

describe("destructive PostgreSQL test guard", () => {
  it("accepts a local disposable database", () => {
    assert.deepEqual(evaluateDestructiveTestTarget(LOCAL_OK, {}), { ok: true, kind: "local" });
    assert.deepEqual(evaluateDestructiveTestTarget("postgres://u:p@localhost:5544/ppms_local_x1", {}), { ok: true, kind: "local" });
  });

  it("refuses everything else, with no CI environment", () => {
    const refused: [string, string | undefined][] = [
      ["system PostgreSQL port", "postgres://postgres@127.0.0.1:5432/ppms_local_qa"],
      ["CI database outside CI", CI_URL],
      ["neon host", "postgres://u:p@ep-cool-123.ap-southeast-1.aws.neon.tech:5432/ppms_local_qa"],
      ["remote host", "postgres://u:p@db.example.com:18919/ppms_local_qa"],
      ["staging database", "postgres://u:p@127.0.0.1:18919/ppms_staging"],
      ["production-like name", "postgres://u:p@127.0.0.1:18919/ppms_local_prod"],
      ["dr_vandana_db", "postgres://u:p@127.0.0.1:18919/dr_vandana_db"],
      ["postgres maintenance database", "postgres://u:p@127.0.0.1:18919/postgres"],
      ["redirecting query", "postgres://u:p@127.0.0.1:18919/ppms_local_qa?host=db.example.com"],
      ["redirecting dbname", "postgres://u:p@127.0.0.1:18919/ppms_local_qa?dbname=ppms_staging"],
      ["wrong scheme", "mysql://u:p@127.0.0.1:18919/ppms_local_qa"],
      ["malformed", "postgres://%%%"],
      ["empty", ""],
      ["undefined", undefined],
    ];
    for (const [name, url] of refused) {
      assert.equal(evaluateDestructiveTestTarget(url, {}).ok, false, name);
      assert.throws(() => assertDestructiveTestTarget(url, {}), /Refusing to run destructive PostgreSQL tests/, name);
    }
  });

  it("allows the CI service container only when both CI variables are set and the target is exactly that container", () => {
    assert.deepEqual(evaluateDestructiveTestTarget(CI_URL, CI_ENV), { ok: true, kind: "ci" });
    assert.deepEqual(evaluateDestructiveTestTarget("postgresql://postgres:postgres@127.0.0.1:5432/appointments", CI_ENV), { ok: true, kind: "ci" });
    for (const [name, url, env] of [
      ["only CI=true", CI_URL, { CI: "true" }],
      ["only GITHUB_ACTIONS", CI_URL, { GITHUB_ACTIONS: "true" }],
      ["flags not 'true'", CI_URL, { CI: "1", GITHUB_ACTIONS: "1" }],
      ["remote host in CI", "postgres://postgres:postgres@db.example.com:5432/appointments", CI_ENV],
      ["neon in CI", "postgres://u:p@ep-1.ap-southeast-1.aws.neon.tech:5432/appointments", CI_ENV],
      ["other database in CI", "postgres://postgres:postgres@localhost:5432/ppms_staging", CI_ENV],
      ["system database in CI", "postgres://postgres:postgres@localhost:5432/postgres", CI_ENV],
      ["other port in CI", "postgres://postgres:postgres@localhost:5433/appointments", CI_ENV],
      ["redirect in CI", `${CI_URL}?host=db.example.com`, CI_ENV],
      ["subpath in CI", `${CI_URL}x`, CI_ENV],
    ] as [string, string, Record<string, string>][]) {
      assert.equal(evaluateDestructiveTestTarget(url, env).ok, false, name);
    }
  });

  it("never puts the URL, host or credentials in a refusal message", () => {
    const secretUrl = "postgres://admin:S3cretPassw0rd@ep-secret-host.neon.tech:5432/prod_data";
    let message = "";
    try {
      assertDestructiveTestTarget(secretUrl, {});
    } catch (error) {
      message = (error as Error).message;
    }
    assert.ok(message.length > 0);
    for (const secret of ["S3cretPassw0rd", "admin", "ep-secret-host", "prod_data"]) {
      assert.equal(message.includes(secret), false, secret);
    }
  });

  it("resolveDestructiveTestTarget skips when unset, enables a valid target, and throws (never skips) for a refused one", () => {
    assert.deepEqual(resolveDestructiveTestTarget({}), { url: undefined, enabled: false });
    assert.deepEqual(resolveDestructiveTestTarget({ APPOINTMENT_PG_URL: "  " }), { url: undefined, enabled: false });
    assert.deepEqual(resolveDestructiveTestTarget({ APPOINTMENT_PG_URL: LOCAL_OK }), { url: LOCAL_OK, enabled: true });
    assert.throws(() => resolveDestructiveTestTarget({ APPOINTMENT_PG_URL: "postgres://u:p@db.example.com:5432/app" }), /Refusing/);
    assert.throws(() => resolveDestructiveTestTarget({ APPOINTMENT_PG_URL: "not-a-url" }), /Refusing/);
  });
});

describe("every destructive test file is guarded (including future ones)", () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (name.endsWith(".ts") || name.endsWith(".mjs")) out.push(full);
    }
    return out;
  }
  const files = [...walk(join(process.cwd(), "src")), ...walk(join(process.cwd(), "scripts"))];

  it("no file outside the guard reads APPOINTMENT_PG_URL, and every *.pg.test.ts resolves and re-asserts the target", () => {
    const pg = files.filter((f) => /\.pg\.test\.ts$/.test(f));
    assert.ok(pg.length >= 4, "the four known PostgreSQL test files are present");
    for (const file of pg) {
      const text = readFileSync(file, "utf8");
      assert.match(text, /resolveDestructiveTestTarget\(\)/, file);
      assert.match(text, /assertDestructiveTestTarget\(url\)/, file);
      assert.equal(/process\.env\.APPOINTMENT_PG_URL/.test(text), false, `${file} must not read the variable directly`);
      assert.ok(text.indexOf("assertDestructiveTestTarget(url)") < text.indexOf("DROP SCHEMA"), `${file}: the guard runs before the destructive statement`);
    }
    for (const file of files) {
      if (file.endsWith("destructive-test-guard.ts") || file.endsWith("destructive-test-guard.test.ts")) continue;
      const text = readFileSync(file, "utf8");
      if (/\.pg\.test\.ts$/.test(file)) continue;
      assert.equal(/process\.env\.APPOINTMENT_PG_URL/.test(text), false, `${file} reads the destructive-test variable outside the guard`);
    }
  });

  it("no file other than a guarded *.pg.test.ts issues DROP SCHEMA ... CASCADE against a database", () => {
    for (const file of files) {
      // the guard source only mentions the statement in a comment and executes no SQL
      if (/\.pg\.test\.ts$/.test(file) || file.endsWith("destructive-test-guard.test.ts") || file.endsWith("destructive-test-guard.ts")) continue;
      assert.equal(/DROP\s+SCHEMA/i.test(readFileSync(file, "utf8")), false, `${file} contains DROP SCHEMA`);
    }
  });
});
