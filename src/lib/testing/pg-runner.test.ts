import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

type Runner = {
  discoverPgTests: (root: string) => string[];
  summarize: (output: string) => { tests: number | null; pass: number | null; fail: number | null; skipped: number | null };
  evaluate: (files: string[], results: unknown[], env?: Record<string, string | undefined>) => string[];
};

async function load(): Promise<Runner> {
  return (await import(pathToFileURL(join(process.cwd(), "scripts/lib/pg-test-runner.mjs")).href)) as Runner;
}

const ok = (file: string, tests = 3) => ({ file, exitCode: 0, summary: { tests, pass: tests, fail: 0, skipped: 0 } });
const env = { APPOINTMENT_PG_URL: "postgresql://x" };

describe("PostgreSQL integration-test discovery and CI gating (S1-09)", () => {
  it("[TC-ENQ-073] discovers every *.pg.test.ts file, including the enquiry and availability administration tests", async () => {
    const { discoverPgTests } = await load();
    const found = discoverPgTests(process.cwd());
    for (const required of [
      "src/lib/enquiry/schema.pg.test.ts",
      "src/lib/appointments/availability-admin.pg.test.ts",
      "src/lib/appointments/booking.pg.test.ts",
      "src/lib/appointments/lifecycle.pg.test.ts",
      "src/lib/notifications/dispatcher.pg.test.ts",
      "src/lib/identity/schema.pg.test.ts",
    ]) {
      assert.ok(found.includes(required), required);
    }
    assert.ok(found.every((file) => file.endsWith(".pg.test.ts")));
  });

  it("[TC-ENQ-073] a clean run passes; zero tests, skips, failures, missing files, a missing URL or no discovery all fail", async () => {
    const { evaluate, summarize } = await load();
    const files = ["a.pg.test.ts", "b.pg.test.ts"];
    assert.deepEqual(evaluate(files, files.map((f) => ok(f)), env), []);
    assert.match(evaluate(files, files.map((f) => ok(f)), {}).join(), /APPOINTMENT_PG_URL is not set/);
    assert.match(evaluate([], [], env).join(), /no \*\.pg\.test\.ts files/);
    assert.match(evaluate(files, [ok("a.pg.test.ts")], env).join(), /b\.pg\.test\.ts: was not executed/);
    const zero = { file: "b.pg.test.ts", exitCode: 0, summary: { tests: 0, pass: 0, fail: 0, skipped: 0 } };
    assert.match(evaluate(files, [ok("a.pg.test.ts"), zero], env).join(), /reported no tests/);
    const skipped = { file: "b.pg.test.ts", exitCode: 0, summary: { tests: 3, pass: 2, fail: 0, skipped: 1 } };
    assert.match(evaluate(files, [ok("a.pg.test.ts"), skipped], env).join(), /1 skipped/);
    const failed = { file: "b.pg.test.ts", exitCode: 1, summary: { tests: 3, pass: 2, fail: 1, skipped: 0 } };
    assert.match(evaluate(files, [ok("a.pg.test.ts"), failed], env).join(), /exit code 1/);
    const unparsed = { file: "b.pg.test.ts", exitCode: 0, summary: summarize("no summary here") };
    assert.match(evaluate(files, [ok("a.pg.test.ts"), unparsed], env).join(), /reported no tests/);
    assert.deepEqual(summarize("ℹ tests 7\nℹ pass 7\nℹ fail 0\nℹ skipped 0\n"), { tests: 7, pass: 7, fail: 0, skipped: 0 });
  });

  it("[TC-ENQ-073] npm run test:pg refuses to run without a database URL instead of skipping", () => {
    const run = spawnSync(process.execPath, ["scripts/run-pg-tests.mjs"], { encoding: "utf8", env: { ...process.env, APPOINTMENT_PG_URL: "" } });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /APPOINTMENT_PG_URL is not set/);
  });

  it("[TC-ENQ-073] the CI workflow runs the discovery-based command serially, not a hand-maintained file list, and caps the unit-test concurrency", () => {
    const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
    assert.match(workflow, /run: npm run test:pg/);
    assert.ok(!/tsx --test[^\n]*\.pg\.test\.ts/.test(workflow), "no hand-maintained list of pg files");
    assert.match(workflow, /TEST_CONCURRENCY:\s*"?4"?/);
    assert.match(workflow, /APPOINTMENT_PG_URL: postgres:\/\/postgres:postgres@localhost:5432\/appointments/);
    assert.match(readFileSync("package.json", "utf8"), /"test:pg": "node scripts\/run-pg-tests\.mjs"/);
  });
});
