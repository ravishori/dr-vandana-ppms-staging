/**
 * Validates the QA test catalogue in docs/qa/test-cases (QA-Foundation Q3).
 *   npm run qa:validate
 * Exit 1 on any error. No network, no database.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const casesDir = path.join(root, "docs", "qa", "test-cases");
const COLUMNS = ["ID", "Feature", "Scenario", "Persona", "Type", "Automation", "Test file", "Status", "Result", "SHA", "Date"];
const TYPES = ["FUNCTIONAL", "AUTHORIZATION", "MFA", "DATA_PROTECTION", "LIFECYCLE", "INPUT_SAFETY", "NOTIFICATION", "DATABASE", "CONCURRENCY", "BROWSER", "BACKUP", "RELEASE"];
const AUTOMATION = ["AUTOMATED", "PLANNED", "MANUAL"];
const STATUS = ["PLANNED", "EXECUTED"];
const RESULT = ["PASS", "FAIL"];
const AREAS = { AVL: "availability.md", ENQ: "enquiry.md", PAT: "patients.md", APT: "appointments.md", NTF: "notifications.md", OBS: "observability.md", RBAC: "rbac.md" };
const ID_RE = /^TC-(AVL|ENQ|PAT|APT|NTF|OBS|RBAC)-(\d{3})$/;

function commitExists(sha) {
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function parse(file) {
  const rows = [];
  const lines = readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n");
  let header = false;
  for (const line of lines) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells[0] === "ID") {
      header = true;
      if (cells.join("|") !== COLUMNS.join("|")) rows.push({ error: `${path.basename(file)}: header must be ${COLUMNS.join(" | ")}` });
      continue;
    }
    if (!header || /^-+$/.test(cells[0])) continue;
    rows.push({ file: path.basename(file), cells: Object.fromEntries(COLUMNS.map((c, i) => [c, cells[i] ?? ""])) });
  }
  return rows;
}

function isShallowRepository() {
  try {
    return execFileSync("git", ["rev-parse", "--is-shallow-repository"], { encoding: "utf8" }).trim() === "true";
  } catch {
    return false;
  }
}

const errors = [];
const seen = new Set();
// Recorded commit SHAs are only meaningful against full history. A shallow clone cannot prove them, so validation fails
// loudly (it never skips): CI must fetch full history (actions/checkout with fetch-depth: 0).
if (isShallowRepository()) {
  console.error("qa:validate FAILED: this is a shallow Git clone, so the recorded commit SHAs cannot be verified.");
  console.error("Fetch the full history (git fetch --unshallow, or actions/checkout with fetch-depth: 0) and run again.");
  process.exit(1);
}
let total = 0;
let executed = 0;
if (!existsSync(casesDir)) errors.push("docs/qa/test-cases is missing");
else {
  for (const name of readdirSync(casesDir).filter((n) => n.endsWith(".md"))) {
    for (const row of parse(path.join(casesDir, name))) {
      if (row.error) {
        errors.push(row.error);
        continue;
      }
      const c = row.cells;
      const where = `${row.file}: ${c.ID || "(no id)"}`;
      total++;
      const m = ID_RE.exec(c.ID);
      if (!m) {
        errors.push(`${where}: ID must match TC-(AVL|ENQ|PAT)-nnn`);
        continue;
      }
      if (AREAS[m[1]] !== row.file) errors.push(`${where}: belongs in ${AREAS[m[1]]}`);
      if (seen.has(c.ID)) errors.push(`${where}: duplicate ID`);
      seen.add(c.ID);
      if (!TYPES.includes(c.Type)) errors.push(`${where}: invalid Type '${c.Type}'`);
      if (!AUTOMATION.includes(c.Automation)) errors.push(`${where}: invalid Automation '${c.Automation}'`);
      if (!STATUS.includes(c.Status)) errors.push(`${where}: invalid Status '${c.Status}'`);
      if (!c.Scenario || c.Scenario === "-") errors.push(`${where}: Scenario is required`);
      if (c.Status === "PLANNED") {
        for (const f of ["Result", "SHA", "Date"]) if (c[f] !== "-") errors.push(`${where}: a PLANNED case must show '-' in ${f}`);
      } else if (c.Status === "EXECUTED") {
        executed++;
        if (!RESULT.includes(c.Result)) errors.push(`${where}: EXECUTED needs Result PASS or FAIL`);
        if (!/^[0-9a-f]{7,40}$/.test(c.SHA)) errors.push(`${where}: EXECUTED needs a commit SHA`);
        else if (!commitExists(c.SHA)) errors.push(`${where}: commit ${c.SHA} does not exist in this repository`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(c.Date)) errors.push(`${where}: EXECUTED needs an ISO date`);
        if (c.Automation !== "AUTOMATED" && c.Automation !== "MANUAL") errors.push(`${where}: EXECUTED needs Automation AUTOMATED or MANUAL`);
        if (m[1] === "ENQ" && c.Automation !== "AUTOMATED") errors.push(`${where}: an enquiry case cannot be EXECUTED without an automated test`);
      }
      if (c.Automation === "AUTOMATED") {
        const file = path.join(root, c["Test file"]);
        if (!c["Test file"] || c["Test file"] === "-" || !existsSync(file)) errors.push(`${where}: AUTOMATED needs an existing Test file`);
        else if (!readFileSync(file, "utf8").includes(`[${c.ID}]`)) errors.push(`${where}: test file does not contain '[${c.ID}]' in a test title`);
      } else if (c["Test file"] !== "-") {
        errors.push(`${where}: only AUTOMATED cases name a Test file`);
      }
    }
  }
  for (const [area, file] of Object.entries(AREAS)) if (!existsSync(path.join(casesDir, file))) errors.push(`${file} (area ${area}) is missing`);
}

const filtered = errors.filter(Boolean);
if (filtered.length > 0) {
  console.error(`qa:validate FAILED (${filtered.length}):`);
  for (const e of filtered) console.error(` - ${e}`);
  process.exit(1);
}
console.log(`qa:validate OK: ${total} cases (${executed} executed, ${total - executed} planned).`);
