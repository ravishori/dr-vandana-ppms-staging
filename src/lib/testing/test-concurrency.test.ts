import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { describe, it } from "node:test";

type Plan = { args: string[]; value: number | null; source: string };
type Module = {
  MAX_DEFAULT: number;
  parseCli: (argv: string[]) => { kind: string; value?: number } | null;
  resolveTestConcurrency: (env: Record<string, string | undefined>, cli: { kind: string; value?: number } | null, system: { freeBytes: number; cpus: number }) => Plan;
};
const load = async () => (await import(pathToFileURL(join(process.cwd(), "scripts/lib/test-concurrency.mjs")).href)) as Module;
const GB = 1024 ** 3;

describe("default test reliability: bounded concurrency with explicit overrides (S1-14)", () => {
  it("[TC-ENQ-079] the default is bounded by free memory and CPUs, never above 4 and never below 1", async () => {
    const { resolveTestConcurrency, MAX_DEFAULT } = await load();
    assert.equal(MAX_DEFAULT, 4);
    const at = (freeGb: number, cpus: number) => resolveTestConcurrency({}, null, { freeBytes: freeGb * GB, cpus }).value;
    assert.equal(at(64, 32), 4, "plenty of memory: capped at 4, not Node's cpus-1");
    assert.equal(at(10, 12), 4);
    assert.equal(at(5, 12), 2, "5 GB free allows 2 files");
    assert.equal(at(2.5, 12), 1);
    assert.equal(at(1, 12), 1, "very little memory still runs (serially), never zero");
    assert.equal(at(0, 12), 1);
    assert.equal(at(64, 2), 1, "cpus-1 bound");
    assert.equal(at(64, 1), 1);
    const plan = resolveTestConcurrency({}, null, { freeBytes: 10 * GB, cpus: 12 });
    assert.deepEqual(plan.args, ["--test-concurrency=4"]);
    assert.match(plan.source, /default/);
  });

  it("[TC-ENQ-079] explicit choices win: TEST_CONCURRENCY, --concurrency, --serial and --unlimited; invalid values fail", async () => {
    const { resolveTestConcurrency, parseCli } = await load();
    const system = { freeBytes: 1 * GB, cpus: 12 };
    assert.equal(resolveTestConcurrency({ TEST_CONCURRENCY: "6" }, null, system).value, 6, "the environment may exceed the default cap deliberately");
    assert.equal(resolveTestConcurrency({ TEST_CONCURRENCY: "1" }, null, { freeBytes: 99 * GB, cpus: 12 }).value, 1);
    assert.equal(resolveTestConcurrency({ TEST_CONCURRENCY: "" }, null, { freeBytes: 99 * GB, cpus: 12 }).value, 4, "an empty value means unset");
    assert.deepEqual(resolveTestConcurrency({ TEST_CONCURRENCY: "9" }, parseCli(["--serial"]), system).args, ["--test-concurrency=1"], "the command line wins over the environment");
    assert.equal(resolveTestConcurrency({}, parseCli(["--concurrency=3"]), system).value, 3);
    const unlimited = resolveTestConcurrency({}, parseCli(["--unlimited"]), system);
    assert.deepEqual(unlimited.args, [], "unlimited passes no cap (Node's own default)");
    assert.equal(unlimited.value, null);
    for (const bad of ["0", "100", "abc", "-1", "2.5", " 4"]) {
      assert.throws(() => resolveTestConcurrency({ TEST_CONCURRENCY: bad }, null, system), /whole number from 1 to 99/, bad);
    }
    for (const badArg of ["--concurrency=0", "--concurrency=100", "--bogus", "--serial=1"]) {
      assert.throws(() => parseCli([badArg]), /unknown argument/, badArg);
    }
  });

  it("[TC-ENQ-079] the runner uses the resolver, reports the chosen concurrency, still runs every file and passes real failures through", () => {
    const script = readFileSync("scripts/run-unit-tests.mjs", "utf8");
    assert.match(script, /resolveTestConcurrency\(process\.env, parseCli\(process\.argv\.slice\(2\)\)\)/);
    assert.match(script, /process\.exit\(result\.status === null \? 1 : result\.status\)/, "the child's exit status is the run's exit status");
    assert.match(script, /walk\(join\(process\.cwd\(\), "src\/lib"\)\)/);
    assert.match(script, /walk\(join\(process\.cwd\(\), "src\/data"\)\)/);
    const bad = spawnSync(process.execPath, ["scripts/run-unit-tests.mjs"], { encoding: "utf8", env: { ...process.env, TEST_CONCURRENCY: "0" } });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /TEST_CONCURRENCY must be a whole number/);
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    assert.equal(pkg.scripts.test, "node scripts/run-unit-tests.mjs");
    assert.equal(pkg.scripts["test:serial"], "node scripts/run-unit-tests.mjs --serial");
    assert.equal(pkg.scripts["test:unlimited"], "node scripts/run-unit-tests.mjs --unlimited");
  });
});
