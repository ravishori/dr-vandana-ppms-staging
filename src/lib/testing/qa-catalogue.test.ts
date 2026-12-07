import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, describe, it } from "node:test";

const git = (cwd: string, ...args: string[]) => {
  const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  assert.equal(run.status, 0, `git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
};
const created: string[] = [];
const temp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
};
after(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});
const validate = (cwd: string) => spawnSync(process.execPath, ["scripts/qa-catalogue.mjs"], { cwd, encoding: "utf8" });

const HEADER = "| ID | Feature | Scenario | Persona | Type | Automation | Test file | Status | Result | SHA | Date |\n|---|---|---|---|---|---|---|---|---|---|---|\n";

/** A tiny repository with two commits: the first holds a test file, the second a catalogue that cites the first. */
function makeSourceRepo(sha?: string) {
  const dir = temp("qa-cat-");
  git(dir, "init", "-q");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "docs/qa/test-cases"), { recursive: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  copyFileSync(join(process.cwd(), "scripts/qa-catalogue.mjs"), join(dir, "scripts/qa-catalogue.mjs"));
  writeFileSync(join(dir, "src/sample.test.ts"), 'it("[TC-AVL-001] sample", () => {});\n');
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  const first = git(dir, "rev-parse", "--short", "HEAD");
  const cited = sha ?? first;
  writeFileSync(
    join(dir, "docs/qa/test-cases/availability.md"),
    `${HEADER}| TC-AVL-001 | F | executed sample | - | DATABASE | AUTOMATED | src/sample.test.ts | EXECUTED | PASS | ${cited} | 2026-11-30 |\n`,
  );
  writeFileSync(join(dir, "docs/qa/test-cases/patients.md"), HEADER);
  writeFileSync(join(dir, "docs/qa/test-cases/appointments.md"), HEADER);
  writeFileSync(join(dir, "docs/qa/test-cases/notifications.md"), HEADER);
  writeFileSync(join(dir, "docs/qa/test-cases/observability.md"), HEADER);
  writeFileSync(join(dir, "docs/qa/test-cases/rbac.md"), HEADER);
  writeFileSync(join(dir, "docs/qa/test-cases/enquiry.md"), `${HEADER}| TC-ENQ-001 | F | planned sample | - | FUNCTIONAL | PLANNED | - | PLANNED | - | - | - |\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "second");
  return { dir, first };
}

describe("QA catalogue SHA validation with shallow and full clones (CI failure 2)", () => {
  it("[TC-ENQ-075] the CI verify job checks out full history (fetch-depth 0) before qa:validate", () => {
    const workflow = readFileSync(".github/workflows/ci.yml", "utf8").replace(/\r\n/g, "\n");
    const verify = workflow.slice(workflow.indexOf("  verify:"), workflow.indexOf("  appointment-pg-concurrency:"));
    assert.match(verify, /uses: actions\/checkout@v4\n\s+with:\n(?:\s+#[^\n]*\n)?\s+fetch-depth: 0/);
    assert.ok(verify.indexOf("fetch-depth: 0") < verify.indexOf("npm run qa:validate"));
  });

  it("[TC-ENQ-075] a full clone validates; a depth-1 clone fails loudly instead of skipping; unshallowing makes it pass again", () => {
    const { dir } = makeSourceRepo();
    assert.equal(validate(dir).status, 0, validate(dir).stderr + validate(dir).stdout);
    const shallow = temp("qa-cat-shallow-");
    git(shallow, "clone", "-q", "--depth", "1", pathToFileURL(dir).href, "clone");
    const clone = join(shallow, "clone");
    assert.equal(git(clone, "rev-parse", "--is-shallow-repository"), "true");
    const failed = validate(clone);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /shallow Git clone/);
    assert.match(failed.stderr, /fetch-depth: 0|--unshallow/);
    git(clone, "fetch", "-q", "--unshallow");
    const fixed = validate(clone);
    assert.equal(fixed.status, 0, fixed.stderr + fixed.stdout);
    assert.match(fixed.stdout, /qa:validate OK: 2 cases \(1 executed, 1 planned\)/);
  });

  it("[TC-ENQ-075] in a full clone an unknown, malformed or future commit reference still fails (the check is not weakened)", () => {
    for (const bad of ["deadbeef", "0123456", "zzzzzzz", "abc"]) {
      const { dir } = makeSourceRepo(bad);
      const run = validate(dir);
      assert.equal(run.status, 1, bad);
      assert.match(run.stderr, /does not exist in this repository|needs a commit SHA/, bad);
    }
  });

  it("[TC-ENQ-075] the real catalogue's recorded commits all resolve in this repository's history", () => {
    const shallow = spawnSync("git", ["rev-parse", "--is-shallow-repository"], { encoding: "utf8" }).stdout.trim() === "true";
    if (shallow) assert.fail("the test environment must have full history (see CI checkout fetch-depth)");
    const run = validate(process.cwd());
    assert.equal(run.status, 0, run.stderr + run.stdout);
  });
});
