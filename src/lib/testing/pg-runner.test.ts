import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

type Summary = { format: string | null; tests: number | null; suites: number | null; pass: number | null; fail: number | null; cancelled: number | null; skipped: number | null; todo: number | null };
type Runner = {
  REPORTER_ARGS: string[];
  discoverPgTests: (root: string) => string[];
  summarize: (output: string) => Summary;
  evaluate: (files: string[], results: unknown[], env?: Record<string, string | undefined>) => string[];
};

async function load(): Promise<Runner> {
  return (await import(pathToFileURL(join(process.cwd(), "scripts/lib/pg-test-runner.mjs")).href)) as Runner;
}

const clean = (file: string, tests = 3): { file: string; exitCode: number; summary: Partial<Summary> } => ({
  file,
  exitCode: 0,
  summary: { format: "tap", tests, suites: 1, pass: tests, fail: 0, cancelled: 0, skipped: 0, todo: 0 },
});
const env = { APPOINTMENT_PG_URL: "postgresql://x" };

describe("PostgreSQL integration-test discovery, output parsing and CI gating (S1-09)", () => {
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

  it("[TC-ENQ-074] parses the exact TAP summary observed on GitHub Actions (Node 22, piped output)", async () => {
    const { summarize } = await load();
    const fixture = readFileSync(join(process.cwd(), "src/lib/testing/fixtures/ci-tap-summary.txt"), "utf8");
    assert.match(fixture, /^# tests 881$/m);
    assert.deepEqual(summarize(fixture), { format: "tap", tests: 881, suites: 191, pass: 881, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
    assert.deepEqual(summarize(fixture.replace(/\n/g, "\r\n")), summarize(fixture), "CRLF output parses the same");
  });

  it("[TC-ENQ-074] still parses the spec reporter format, and the last summary wins", async () => {
    const { summarize } = await load();
    const spec = "ℹ tests 7\nℹ suites 2\nℹ pass 7\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 12.5\n";
    assert.deepEqual(summarize(spec), { format: "spec", tests: 7, suites: 2, pass: 7, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
    assert.equal(summarize("# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# tests 5\n# pass 5\n# fail 0\n# skipped 0\n").tests, 5);
  });

  it("[TC-ENQ-074] malformed, incomplete and empty output never yields counts, and the evaluation rejects it (exit code 0 is not proof)", async () => {
    const { summarize, evaluate } = await load();
    for (const bad of ["", "no summary here", "tests 7", "# tests seven", "#tests 7", "ℹtests 7", "# tests 7 extra", "random # tests 7 mid-line", "# Tests 7"]) {
      assert.equal(summarize(bad).tests, null, JSON.stringify(bad));
    }
    // incomplete: tests present but pass/fail/skipped missing
    const partial = summarize("# tests 4\n# pass 4\n");
    assert.equal(partial.tests, 4);
    assert.equal(partial.fail, null);
    const files = ["a.pg.test.ts"];
    for (const summary of [summarize(""), partial, summarize("# tests 0\n# pass 0\n# fail 0\n# skipped 0\n")]) {
      const problems = evaluate(files, [{ file: "a.pg.test.ts", exitCode: 0, summary }], env);
      assert.ok(problems.length > 0, JSON.stringify(summary));
    }
    assert.match(evaluate(files, [{ file: "a.pg.test.ts", exitCode: 0, summary: summarize("") }], env).join(), /summary could not be read/);
  });

  it("[TC-ENQ-073] a clean run passes; zero tests, skips, cancellations, failures, missing files, a missing URL or no discovery all fail", async () => {
    const { evaluate } = await load();
    const files = ["a.pg.test.ts", "b.pg.test.ts"];
    assert.deepEqual(evaluate(files, files.map((f) => clean(f)), env), []);
    assert.match(evaluate(files, files.map((f) => clean(f)), {}).join(), /APPOINTMENT_PG_URL is not set/);
    assert.match(evaluate([], [], env).join(), /no \*\.pg\.test\.ts files/);
    assert.match(evaluate(files, [clean("a.pg.test.ts")], env).join(), /b\.pg\.test\.ts: was not executed/);
    const variant = (over: Partial<Summary>, exitCode = 0) => ({ file: "b.pg.test.ts", exitCode, summary: { ...clean("b.pg.test.ts").summary, ...over } });
    assert.match(evaluate(files, [clean("a.pg.test.ts"), variant({ tests: 0, pass: 0 })], env).join(), /reported no tests/);
    assert.match(evaluate(files, [clean("a.pg.test.ts"), variant({ pass: 2, skipped: 1 })], env).join(), /1 skipped/);
    assert.match(evaluate(files, [clean("a.pg.test.ts"), variant({ pass: 2, fail: 1 })], env).join(), /1 failed/);
    assert.match(evaluate(files, [clean("a.pg.test.ts"), variant({ cancelled: 1 })], env).join(), /1 cancelled/);
    assert.match(evaluate(files, [clean("a.pg.test.ts"), variant({}, 1)], env).join(), /exit code 1/);
    assert.match(evaluate(files, [clean("a.pg.test.ts"), variant({ pass: 2 })], env).join(), /2 passed of 3/);
  });

  it("[TC-ENQ-074] the runner starts the test process with an explicit TAP reporter and the current Node produces a parseable summary", async (t) => {
    const { REPORTER_ARGS, summarize } = await load();
    assert.deepEqual(REPORTER_ARGS, ["--test-reporter=tap"]);
    assert.match(readFileSync("scripts/run-pg-tests.mjs", "utf8"), /\.\.\.REPORTER_ARGS/);
    const dir = mkdtempSync(join(tmpdir(), "pgrunner-"));
    const file = join(dir, "sample.test.mjs");
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(file, 'import { it } from "node:test"; it("a", () => {}); it("b", () => {}); it("c", { skip: true }, () => {});');
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT; // this test itself runs inside node:test
    const run = spawnSync(process.execPath, ["--test", ...REPORTER_ARGS, file], { encoding: "utf8", env: childEnv });
    const summary = summarize(`${run.stdout}${run.stderr}`);
    assert.equal(summary.format, "tap");
    assert.deepEqual([summary.tests, summary.pass, summary.skipped, summary.fail], [3, 2, 1, 0]);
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
