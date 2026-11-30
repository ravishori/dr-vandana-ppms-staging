import { readdirSync } from "node:fs";
import path from "node:path";

/**
 * Discovery and evaluation for the real-PostgreSQL integration tests (`*.pg.test.ts`).
 * The rules are deliberately strict so CI cannot go green by skipping or by misreading output:
 *  - every `*.pg.test.ts` under src is discovered (no hand-maintained list);
 *  - the database URL must be set (a missing URL is a failure, never a silent skip);
 *  - the test process is started with an explicit reporter, and its summary must be parseable: missing counts are a
 *    failure, never "probably fine"; an exit code of 0 alone is not evidence that tests ran;
 *  - each file must report at least one test, all passing, none skipped, none cancelled, none failed.
 */
export const REPORTER_ARGS = ["--test-reporter=tap"];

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

const LABELS = ["tests", "suites", "pass", "fail", "cancelled", "skipped", "todo"];

/**
 * Reads the node:test summary in either supported format:
 *   TAP  (`# tests N`, what GitHub Actions' Node 22 produces for a piped process, and what the runner now requests)
 *   spec (`ℹ tests N`, the interactive default of newer Node versions)
 * The LAST occurrence of each counter wins. A counter that is absent is null (and later treated as a failure).
 */
export function summarize(output) {
  const text = String(output ?? "").replace(/\r\n/g, "\n");
  const read = (prefix, label) => {
    const matches = [...text.matchAll(new RegExp(`^${prefix} ${label} (\\d+)[ \\t]*$`, "gm"))];
    return matches.length > 0 ? Number(matches.at(-1)[1]) : null;
  };
  const result = { format: null };
  for (const [format, prefix] of [["tap", "#"], ["spec", "ℹ"]]) {
    const counts = Object.fromEntries(LABELS.map((label) => [label, read(prefix, label)]));
    if (counts.tests !== null) {
      Object.assign(result, counts, { format });
      return result;
    }
  }
  return { format: null, ...Object.fromEntries(LABELS.map((label) => [label, null])) };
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
    const { tests, pass, fail, skipped, cancelled } = result.summary;
    if (result.exitCode !== 0) problems.push(`${file}: exit code ${result.exitCode}`);
    if (tests === null || pass === null || fail === null || skipped === null) {
      problems.push(`${file}: the test summary could not be read (counts missing); exit code 0 alone is not accepted as proof`);
      continue;
    }
    if (tests === 0) problems.push(`${file}: reported no tests (silently skipped?)`);
    if (skipped) problems.push(`${file}: ${skipped} skipped`);
    if (fail) problems.push(`${file}: ${fail} failed`);
    if (cancelled) problems.push(`${file}: ${cancelled} cancelled`);
    if (pass !== tests) problems.push(`${file}: ${pass} passed of ${tests}`);
  }
  return problems;
}
