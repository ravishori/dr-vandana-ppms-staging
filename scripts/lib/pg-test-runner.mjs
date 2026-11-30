import { readdirSync } from "node:fs";
import path from "node:path";

/**
 * Discovery and evaluation for the real-PostgreSQL integration tests (`*.pg.test.ts`).
 * The rules are deliberately strict so CI cannot go green by skipping:
 *  - every `*.pg.test.ts` under src is discovered (no hand-maintained list);
 *  - the database URL must be set (a missing URL is a failure, never a silent skip);
 *  - each file must report at least one test, none skipped, none failed.
 */
export function discoverPgTests(root, dir = "src") {
  const found = [];
  const walk = (current) => {
    for (const entry of readdirSync(path.join(root, current), { withFileTypes: true })) {
      const relative = path.posix.join(current.split(path.sep).join("/"), entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== ".next") walk(relative);
      } else if (entry.name.endsWith(".pg.test.ts")) {
        found.push(relative);
      }
    }
  };
  walk(dir);
  return found.sort();
}

/** Reads the node:test summary lines (`ℹ tests N`, `ℹ pass N`, `ℹ fail N`, `ℹ skipped N`). */
export function summarize(output) {
  const read = (label) => {
    const match = new RegExp(`^ℹ ${label} (\\d+)\\s*$`, "m").exec(output);
    return match ? Number(match[1]) : null;
  };
  return { tests: read("tests"), pass: read("pass"), fail: read("fail"), skipped: read("skipped") };
}

/** results: [{ file, exitCode, summary }]. Returns the list of problems (empty means every check passed). */
export function evaluate(files, results, env = process.env) {
  const problems = [];
  if (!env.APPOINTMENT_PG_URL) problems.push("APPOINTMENT_PG_URL is not set: PostgreSQL tests must run, not skip");
  if (files.length === 0) problems.push("no *.pg.test.ts files were discovered");
  for (const file of files) {
    const result = results.find((r) => r.file === file);
    if (!result) {
      problems.push(`${file}: was not executed`);
      continue;
    }
    const { tests, pass, fail, skipped } = result.summary;
    if (result.exitCode !== 0) problems.push(`${file}: exit code ${result.exitCode}`);
    if (tests === null || tests === 0) problems.push(`${file}: reported no tests (silently skipped?)`);
    if (skipped) problems.push(`${file}: ${skipped} skipped`);
    if (fail) problems.push(`${file}: ${fail} failed`);
    if (tests !== null && pass !== null && pass !== tests) problems.push(`${file}: ${pass} passed of ${tests}`);
  }
  return problems;
}
