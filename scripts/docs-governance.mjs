/**
 * Documentation governance for docs/project-control (zero dependencies, local only).
 *
 *   npm run docs:audit     print facts derived from the repository (branch, migrations, tables, pages, tests ...)
 *   npm run docs:validate  check the control documents for consistency; exit 1 on any error
 *   npm run docs:report    compute completion metrics from the feature register (evidence-based, never invented)
 *
 * This tool checks that the documents are consistent with the repository. It NEVER certifies that a feature works:
 * a status of TESTED_LOCAL or above is only accepted when evidence is cited, and the evidence itself must be checked by a person.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const dir = path.join(root, "docs", "project-control");
const STATUSES = ["NOT_STARTED", "IN_PROGRESS", "IMPLEMENTED", "TESTED_LOCAL", "TESTED_STAGING", "PRODUCTION_READY", "DEPLOYED", "BLOCKED", "DEPRECATED"];
const RANK = Object.fromEntries(STATUSES.map((s, i) => [s, i]));
const MANDATORY = [
  "README.md", "PROJECT_STATUS.md", "PROJECT_FEATURE_REGISTER.md", "DATABASE_STATUS.md", "API_STATUS.md", "SECURITY_STATUS.md",
  "TESTING_QA_STATUS.md", "DEPLOYMENT_STATUS.md", "DEVELOPMENT_ROADMAP.md", "DECISION_REGISTER.md", "CHANGELOG.md", "LAST_AUDIT.md",
];
const AREAS = { FE: "Frontend", BE: "Backend", DB: "Database", SEC: "Security", TEST: "Testing", DEPLOY: "Deployment" };

function git(...args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}
function read(name) {
  const file = path.join(dir, name);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}
function walk(start, test, out = []) {
  if (!existsSync(start)) return out;
  for (const name of readdirSync(start)) {
    if (name === "node_modules" || name === ".next") continue;
    const full = path.join(start, name);
    if (statSync(full).isDirectory()) walk(full, test, out);
    else if (test(name)) out.push(full);
  }
  return out;
}
function tableRows(text, firstHeader) {
  const rows = [];
  let header = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) {
      header = null;
      continue;
    }
    const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    if (!header) {
      header = cells[0] === firstHeader ? cells : null;
      continue;
    }
    rows.push(Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])));
  }
  return rows;
}
function migrations() {
  return readdirSync(path.join(root, "drizzle")).filter((f) => /^\d{4}_.*\.sql$/.test(f) && !f.endsWith(".down.sql")).sort();
}
function tablesIn(file) {
  const sql = readFileSync(path.join(root, "drizzle", file), "utf8");
  return [...sql.matchAll(/create table (?:if not exists )?(?:"?[a-z_]+"?\.)?"?([a-z_]+)"?/gi)].map((m) => m[1]);
}
function facts() {
  const rel = (p) => path.relative(root, p).split(path.sep).join("/");
  const pages = walk(path.join(root, "src/app"), (n) => n === "page.tsx").map((p) => "/" + rel(p).replace(/^src\/app\/?/, "").replace(/\/?page\.tsx$/, ""));
  const apis = walk(path.join(root, "src/app"), (n) => n === "route.ts").map((p) => rel(p));
  const tests = walk(path.join(root, "src"), (n) => /\.test\.tsx?$/.test(n));
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  return {
    branch: git("branch", "--show-current"),
    sha: git("rev-parse", "--short", "HEAD"),
    dirty: git("status", "--porcelain").split("\n").filter(Boolean),
    migrations: migrations().map((f) => ({ file: f, tables: tablesIn(f), down: existsSync(path.join(root, "drizzle", f.replace(/\.sql$/, ".down.sql"))) })),
    pages,
    apis,
    testFiles: tests.length,
    pgTestFiles: tests.filter((t) => /\.pg\.test\./.test(t)).length,
    scripts: Object.keys(pkg.scripts),
    worktrees: git("worktree", "list").split("\n").filter(Boolean),
  };
}

function audit() {
  const f = facts();
  console.log(`Branch: ${f.branch}\nCommit: ${f.sha}\nUncommitted entries: ${f.dirty.length}`);
  console.log(`\nMigration files (${f.migrations.length}) - these EXIST; execution status is recorded only in DATABASE_STATUS.md:`);
  for (const m of f.migrations) console.log(`  ${m.file}  tables: ${m.tables.length ? m.tables.join(", ") : "-"}  down: ${m.down ? "yes" : "NO"}`);
  console.log(`\nPages (${f.pages.length}), API routes (${f.apis.length}): ${f.apis.join(", ")}`);
  console.log(`Test files: ${f.testFiles} (destructive *.pg.test files: ${f.pgTestFiles})`);
  console.log(`Worktrees:\n  ${f.worktrees.join("\n  ")}`);
  console.log(`npm scripts: ${f.scripts.join(", ")}`);
}

function validate() {
  const errors = [];
  const warnings = [];
  const f = facts();
  for (const name of MANDATORY) if (!existsSync(path.join(dir, name))) errors.push(`missing mandatory document: ${name}`);

  // Feature register
  const rows = tableRows(read("PROJECT_FEATURE_REGISTER.md"), "ID");
  if (rows.length === 0) errors.push("PROJECT_FEATURE_REGISTER.md has no feature rows");
  const ids = new Set();
  const required = ["Scope", "Module", "Feature", "FE", "BE", "DB", "SEC", "TEST", "DEPLOY", "Evidence", "Remaining", "Deps", "Verified"];
  for (const row of rows) {
    if (ids.has(row.ID)) errors.push(`duplicate feature ID ${row.ID}`);
    ids.add(row.ID);
    if (!/^[A-Z]{2,5}-\d{3}$/.test(row.ID)) errors.push(`${row.ID}: ID must look like AUTH-001`);
    for (const k of required) if (!row[k]) errors.push(`${row.ID}: empty field ${k}`);
    let top = -1;
    for (const k of Object.keys(AREAS)) {
      const v = row[k];
      if (v === "N/A" || v === "NOT_AUDITED") continue;
      if (!(v in RANK)) errors.push(`${row.ID}: invalid status "${v}" in ${k}`);
      else top = Math.max(top, RANK[v]);
    }
    const claimsVerified = Object.keys(AREAS).some((k) => RANK[row[k]] >= RANK.TESTED_LOCAL && RANK[row[k]] <= RANK.DEPLOYED);
    if (claimsVerified && !/(`[^`]+`|\bTESTING_QA_STATUS\b)/.test(row.Evidence)) errors.push(`${row.ID}: a tested/ready status needs a cited evidence reference`);
    if (claimsVerified && !/^\d{4}-\d{2}-\d{2}$/.test(row.Verified)) errors.push(`${row.ID}: tested status needs a Last verified date (YYYY-MM-DD)`);
    if (row.DEPLOY === "PRODUCTION_READY" && !(RANK[row.TEST] >= RANK.TESTED_STAGING)) {
      errors.push(`${row.ID}: DEPLOY PRODUCTION_READY contradicts TEST ${row.TEST} (needs TESTED_STAGING or higher)`);
    }
    if (row.DEPLOY === "DEPLOYED" && !/deploy/i.test(row.Evidence + " " + row.Remaining)) {
      errors.push(`${row.ID}: DEPLOYED must say how the deployment was verified (mention "deployed"/"deployment" in Evidence or Remaining)`);
    }
    if (RANK[row.TEST] >= RANK.TESTED_LOCAL && RANK[row.BE] < RANK.IMPLEMENTED && row.BE !== "N/A" && RANK[row.FE] < RANK.IMPLEMENTED) {
      errors.push(`${row.ID}: tested while neither FE nor BE is implemented`);
    }
    for (const m of row.Evidence.matchAll(/`((?:src|scripts|drizzle|docs)\/[^`]+)`/g)) {
      const p = m[1].replace(/:\d+$/, "");
      if (!existsSync(path.join(root, p))) errors.push(`${row.ID}: evidence path does not exist: ${p}`);
    }
  }

  // Database inventory must match migration files
  const db = read("DATABASE_STATUS.md");
  for (const m of f.migrations) if (!db.includes(m.file)) errors.push(`DATABASE_STATUS.md does not list migration ${m.file}`);
  for (const m of db.matchAll(/\b(\d{4}_[a-z_]+\.sql)\b/g)) if (!f.migrations.some((x) => x.file === m[1])) errors.push(`DATABASE_STATUS.md lists a migration that does not exist: ${m[1]}`);
  const declared = new Set(f.migrations.flatMap((m) => m.tables));
  for (const t of declared) if (!new RegExp("`" + t + "`").test(db)) errors.push(`DATABASE_STATUS.md does not document table ${t}`);

  // Master status
  const status = read("PROJECT_STATUS.md");
  const sha = /Recorded commit:\s*`([0-9a-f]{7,40})`/.exec(status)?.[1];
  const branch = /Recorded branch:\s*`([^`]+)`/.exec(status)?.[1];
  const shallow = git("rev-parse", "--is-shallow-repository") === "true";
  if (!sha) errors.push("PROJECT_STATUS.md must record 'Recorded commit: `<sha>`'");
  else if (shallow) warnings.push("shallow clone: recorded commit existence and ancestry were not checked");
  else if (git("cat-file", "-t", sha) !== "commit") errors.push(`recorded commit ${sha} does not exist in this repository`);
  else {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", sha, "HEAD"], { cwd: root, stdio: "ignore" });
    } catch {
      errors.push("recorded commit is not an ancestor of HEAD");
    }
  }
  if (!branch) errors.push("PROJECT_STATUS.md must record 'Recorded branch: `<branch>`'");
  if (!/## Critical blockers/.test(status) || !/^\s*[-\d]/m.test(status.split("## Critical blockers")[1] ?? "")) errors.push("PROJECT_STATUS.md must list critical blockers");
  if (!/Last comprehensive audit:\s*\d{4}-\d{2}-\d{2}/.test(status)) errors.push("PROJECT_STATUS.md must state 'Last comprehensive audit: YYYY-MM-DD'");

  // Test evidence rows
  const runs = tableRows(read("TESTING_QA_STATUS.md"), "Date (IST)");
  if (runs.length === 0) errors.push("TESTING_QA_STATUS.md has no recorded test execution");
  for (const r of runs) {
    if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(r["Date (IST)"])) errors.push(`test run has an invalid date: ${r["Date (IST)"]}`);
    if (!/^[0-9a-f]{7,40}\+?$/.test(r.Commit.replace(/`/g, "")) ) errors.push(`test run ${r["Date (IST)"]} lacks a commit SHA`);
    for (const k of ["Environment", "Suite", "Passed", "Failed", "Skipped", "Report"]) if (!r[k]) errors.push(`test run ${r["Date (IST)"]} lacks ${k}`);
  }

  // Roadmap and decisions
  if (!/## Blockers/.test(read("DEVELOPMENT_ROADMAP.md"))) errors.push("DEVELOPMENT_ROADMAP.md must have a '## Blockers' section");
  const decisions = tableRows(read("DECISION_REGISTER.md"), "ID");
  const dIds = new Set();
  for (const d of decisions) {
    if (dIds.has(d.ID)) errors.push(`duplicate decision ID ${d.ID}`);
    dIds.add(d.ID);
    for (const k of ["Date", "Subject", "Decision", "Reasoning", "Alternatives", "Approval", "Superseded by"]) if (!d[k]) errors.push(`${d.ID}: empty field ${k}`);
  }

  // Sensitive information
  const patterns = [
    [/postgres(?:ql)?:\/\/[^\s`"'@]+:[^\s`"'@]+@(?!127\.0\.0\.1|localhost)[a-z0-9.-]+/i, "database URL with credentials"],
    [/AKIA[0-9A-Z]{16}/, "AWS key"], [/-----BEGIN [A-Z ]*PRIVATE KEY/, "private key"], [/\bgh[pousr]_[A-Za-z0-9]{30,}/, "GitHub token"],
    [/\bsk-[A-Za-z0-9]{20,}/, "API key"], [/(?:password|secret|token|api[_-]?key)\s*[:=]\s*[`"']?(?!<|\*|REDACTED|YOUR|example)[A-Za-z0-9+\/_-]{16,}/i, "credential-looking value"],
  ];
  for (const name of MANDATORY) {
    const text = read(name);
    for (const [re, label] of patterns) if (re.test(text)) errors.push(`${name}: possible ${label}`);
  }

  if (f.dirty.length > 0) warnings.push(`${f.dirty.length} uncommitted entr${f.dirty.length === 1 ? "y" : "ies"} in the working tree`);
  for (const w of warnings) console.warn(`warning: ${w}`);
  if (errors.length) {
    console.error(`docs:validate FAILED (${errors.length}):`);
    for (const e of errors) console.error(` - ${e}`);
    process.exit(1);
  }
  console.log(`docs:validate OK: ${MANDATORY.length} documents, ${rows.length} features, ${decisions.length} decisions, ${runs.length} recorded test runs, ${f.migrations.length} migrations consistent.`);
  console.log("This checks consistency only. It does not prove that any feature works.");
}

function report() {
  const rows = tableRows(read("PROJECT_FEATURE_REGISTER.md"), "ID");
  if (rows.length === 0) {
    console.error("No features recorded; metrics are NOT_AUDITED.");
    process.exit(1);
  }
  const pct = (n, d) => (d === 0 ? "N/A" : `${Math.round((n / d) * 100)}% (${n}/${d})`);
  console.log(`Features in register: ${rows.length}. Every feature has equal weight; N/A layers and DEPRECATED rows are excluded from that layer; NOT_AUDITED counts as not done (conservative).`);
  console.log("Development completion = layer status IMPLEMENTED or higher. Verified (local) = TESTED_LOCAL or higher. Verified (staging) = TESTED_STAGING or higher.\n");
  console.log("Layer".padEnd(12) + "Implemented".padEnd(18) + "Verified local+".padEnd(18) + "Verified staging+".padEnd(20) + "Production ready+");
  console.log("(Verified columns use each feature's TEST status; they say nothing about layers marked NOT_AUDITED.)");
  const done = (r, k) => RANK[r[k]] >= RANK.IMPLEMENTED && r[k] !== "BLOCKED";
  for (const key of ["FE", "BE", "DB", "SEC"]) {
    const scoped = rows.filter((r) => r[key] !== "N/A" && r[key] !== "DEPRECATED");
    const impl = scoped.filter((r) => done(r, key));
    const at = (min) => impl.filter((r) => RANK[r.TEST] >= RANK[min]).length;
    console.log(AREAS[key].padEnd(12) + pct(impl.length, scoped.length).padEnd(18) + pct(at("TESTED_LOCAL"), scoped.length).padEnd(18) + pct(at("TESTED_STAGING"), scoped.length).padEnd(20) + pct(impl.filter((r) => RANK[r.DEPLOY] >= RANK.PRODUCTION_READY).length, scoped.length));
  }
  const tests = rows.filter((r) => r.TEST !== "N/A");
  const t = (min) => tests.filter((r) => RANK[r.TEST] >= RANK[min]).length;
  console.log("Testing".padEnd(12) + pct(t("IMPLEMENTED"), tests.length).padEnd(18) + pct(t("TESTED_LOCAL"), tests.length).padEnd(18) + pct(t("TESTED_STAGING"), tests.length).padEnd(20) + pct(t("PRODUCTION_READY"), tests.length));
  const dep = rows.filter((r) => r.DEPLOY !== "N/A");
  console.log("Deployment".padEnd(12) + "-".padEnd(18) + "-".padEnd(18) + "-".padEnd(20) + `deployed ${pct(dep.filter((r) => r.DEPLOY === "DEPLOYED").length, dep.length)}`);
  const layers = ["FE", "BE", "DB", "SEC"];
  const full = rows.filter((r) => layers.every((k) => r[k] === "N/A" || done(r, k)));
  const fullVerified = full.filter((r) => RANK[r.TEST] >= RANK.TESTED_LOCAL);
  console.log(`
Features with every applicable layer IMPLEMENTED: ${pct(full.length, rows.length)}`);
  console.log(`...of which verified locally: ${pct(fullVerified.length, rows.length)}; verified on staging: ${pct(full.filter((r) => RANK[r.TEST] >= RANK.TESTED_STAGING).length, rows.length)}`);
  for (const scope of ["PRODUCTION-LIVE", "PPMS-UNDEPLOYED"]) {
    const group = rows.filter((r) => r.Scope === scope);
    if (group.length === 0) continue;
    const impl = group.filter((r) => layers.every((k) => r[k] === "N/A" || done(r, k)));
    const ver = group.filter((r) => RANK[r.TEST] >= RANK.TESTED_LOCAL);
    const stg = group.filter((r) => RANK[r.TEST] >= RANK.TESTED_STAGING);
    const dep = group.filter((r) => r.DEPLOY === "DEPLOYED");
    const prod = group.filter((r) => r.DEPLOY === "PRODUCTION_READY");
    console.log(`
${scope} (${group.length} features): fully implemented ${pct(impl.length, group.length)}; verified locally ${pct(ver.length, group.length)}; verified on staging ${pct(stg.length, group.length)}; production-ready ${pct(prod.length, group.length)}; deployed ${pct(dep.length, group.length)}`);
  }
  const byStatus = {};
  for (const r of rows) byStatus[r.TEST] = (byStatus[r.TEST] ?? 0) + 1;
  console.log("\nFeatures by Testing status: " + Object.entries(byStatus).map(([k, v]) => `${k}=${v}`).join(", "));
  console.log("Overall production readiness is NOT derived from these numbers; see PROJECT_STATUS.md blockers.");
}

const command = process.argv[2];
if (command === "audit") audit();
else if (command === "validate") validate();
else if (command === "report") report();
else {
  console.error("usage: node scripts/docs-governance.mjs audit|validate|report");
  process.exit(2);
}
