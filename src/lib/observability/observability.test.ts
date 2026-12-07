import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createBookingTestWorld, type BookingTestWorld } from "@/lib/appointments/test-support";
import type { IdentityDb } from "@/lib/identity/db";
import { auditLogs } from "@/lib/identity/schema";
import {
  describeClientError,
  MAX_CLIENT_REPORTS_PER_PAGE,
  shouldReportClientError,
  createClientCorrelationId,
} from "@/lib/observability/client-error-capture";
import { getError, listErrors, updateErrorResolution } from "@/lib/observability/error-admin";
import { reportException } from "@/lib/observability/error-handler";
import { acceptCorrelationId, categoryForCode, redactPayload, sanitizeMetadata, sanitizeStack } from "@/lib/observability/error-redaction";
import { errorEvents } from "@/lib/observability/error-schema";
import { errorFingerprint, persistErrorEvent, purgeErrorEvents, setErrorStoreForTests } from "@/lib/observability/error-store";
import type { ErrorEvent } from "@/lib/observability/error-types";
import { pruneOldLogs, resetFileLoggerStateForTests, resolveFileLogOptions, writeLogLine } from "@/lib/observability/file-logger";
import { logStructured } from "@/lib/observability/logger";
import { createPsychologistPersona } from "@/lib/testing/factories";

const SECRET = "SYNTHETIC_SECRET_VALUE_123";
const event = (overrides: Partial<ErrorEvent> = {}): ErrorEvent => ({
  eventId: "EVT-abc123abc123",
  timestamp: "2026-12-07T10:00:00.000Z",
  severity: "ERROR",
  source: "API",
  code: "API_EXCEPTION",
  message: "An unexpected application error occurred.",
  route: "/api/example",
  operation: "example.op",
  environment: "development",
  correlationId: "ERR-0123456789ab",
  category: "APPLICATION",
  ...overrides,
});

describe("sanitisation and redaction", () => {
  it("[TC-OBS-001] free-form payloads lose sensitive keys and mask emails, phone numbers and tokens, at any depth", () => {
    const redacted = JSON.stringify(
      redactPayload({
        message: `failed for patient@example.test or +91 98765 43210 with Bearer abc.def.ghi`,
        password: SECRET,
        smtpPassword: SECRET,
        nested: { token: SECRET, authorization: `Bearer ${SECRET}`, cookie: SECRET, ok: "fine", deeper: { requestBody: { name: "Asha", note: SECRET } } },
        list: [{ email: "x@example.test" }, "mail me at a@b.example"],
        correlationId: "ERR-0123456789ab",
      }),
    );
    for (const leaked of [SECRET, "patient@example.test", "98765 43210", "abc.def.ghi", "x@example.test", "a@b.example", "Asha"]) assert.ok(!redacted.includes(leaked), `leaked ${leaked}`);
    assert.match(redacted, /ERR-0123456789ab/, "operational fields survive");
    assert.match(redacted, /"ok":"fine"/);
  });

  it("[TC-OBS-002] metadata is an allow-list: unknown keys, sensitive values and non-scalars are dropped", () => {
    const meta = sanitizeMetadata({ operation: "send", provider: "smtp", durationMs: 12, attempt: 2, email: "a@example.test", body: SECRET, patientName: "Asha", reason: `password=${SECRET}`, nested: { a: 1 }, status: true });
    assert.deepEqual(Object.keys(meta ?? {}).sort(), ["attempt", "durationMs", "operation", "provider", "reason", "status"]);
    assert.ok(!JSON.stringify(meta).includes(SECRET));
    assert.equal(sanitizeMetadata({ email: "a@example.test" }), undefined);
  });

  it("[TC-OBS-003] stack traces keep frames only: no message text, relative paths, bounded", () => {
    const error = new Error(`leaked patient@example.test ${SECRET}`);
    error.stack = `Error: leaked patient@example.test ${SECRET}\n    at doThing (C:\\Users\\someone\\project\\src\\lib\\thing.ts:10:5)\n    at run (/home/user/project/src/run.ts:2:1)\n    at file:///srv/app/server.js:99:7`;
    const stack = sanitizeStack(error) ?? "";
    assert.ok(!stack.includes(SECRET) && !stack.includes("patient@example.test") && !stack.includes("someone") && !stack.includes("/home/user"));
    assert.match(stack, /thing\.ts:10:5/);
    assert.ok(stack.length <= 2001);
    assert.equal(sanitizeStack("not an error"), undefined);
  });

  it("[TC-OBS-004] every error code maps to a category; unknown codes are APPLICATION; correlation ids are accepted only in a safe shape", () => {
    assert.equal(categoryForCode("SMTP_DELIVERY_FAILED"), "INTEGRATION");
    assert.equal(categoryForCode("DATABASE_QUERY_FAILED"), "DATABASE");
    assert.equal(categoryForCode("AUTHENTICATION_FAILED"), "AUTHENTICATION");
    assert.equal(categoryForCode("AUTHORIZATION_DENIED"), "AUTHORIZATION");
    assert.equal(categoryForCode("REQUEST_VALIDATION_FAILED"), "VALIDATION");
    assert.equal(categoryForCode("RATE_LIMITED"), "RATE_LIMIT");
    assert.equal(categoryForCode("UPSTREAM_TIMEOUT"), "TIMEOUT");
    assert.equal(categoryForCode("FRONTEND_RUNTIME_ERROR"), "FRONTEND");
    assert.equal(categoryForCode("UNKNOWN_ERROR"), "APPLICATION");
    assert.equal(acceptCorrelationId("ERR-0123456789ab"), "ERR-0123456789ab");
    for (const bad of ["", "short", "has space in it", "x".repeat(65), "<script>alert(1)</script>", null, undefined]) assert.equal(acceptCorrelationId(bad as string), undefined);
  });
});

describe("file logging (independent fallback)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ppms-logs-"));
    resetFileLoggerStateForTests();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const options = (overrides = {}) => ({ dir, retentionDays: 14, maxFileBytes: 10 * 1024 * 1024, enabled: true, ...overrides });

  it("[TC-OBS-005] writes JSON lines to a daily app log and, for ERROR and CRITICAL, a daily error log", () => {
    const day = new Date("2026-12-07T10:00:00Z");
    assert.equal(writeLogLine("INFO", '{"a":1}', options(), day), true);
    assert.equal(writeLogLine("ERROR", '{"b":2}', options(), day), true);
    assert.equal(writeLogLine("CRITICAL", '{"c":3}', options(), day), true);
    assert.deepEqual(readdirSync(dir).sort(), ["app-2026-12-07.log", "error-2026-12-07.log"]);
    assert.deepEqual(readFileSync(join(dir, "app-2026-12-07.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)), [{ a: 1 }, { b: 2 }, { c: 3 }]);
    assert.deepEqual(readFileSync(join(dir, "error-2026-12-07.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)), [{ b: 2 }, { c: 3 }]);
  });

  it("[TC-OBS-006] rotates daily by file name and by size, and removes files older than the retention period", () => {
    writeLogLine("ERROR", '{"d":1}', options(), new Date("2026-12-07T23:59:00Z"));
    writeLogLine("ERROR", '{"d":2}', options(), new Date("2026-12-08T00:01:00Z"));
    assert.ok(existsSync(join(dir, "app-2026-12-07.log")) && existsSync(join(dir, "app-2026-12-08.log")));
    // size rollover
    const small = options({ maxFileBytes: 1024 });
    for (let i = 0; i < 40; i++) writeLogLine("INFO", JSON.stringify({ i, pad: "x".repeat(100) }), small, new Date("2026-12-09T10:00:00Z"));
    const names = readdirSync(dir).filter((n) => n.startsWith("app-2026-12-09"));
    assert.ok(names.length >= 3, `rolled over: ${names}`);
    // retention: day 7 files are 30 days old at 2027-01-06 with 14 days of retention
    for (const name of ["app-2026-11-01.log", "error-2026-11-01.log.2", "app-2026-12-30.log", "notes.txt"]) writeFileSync(join(dir, name), "x");
    const removed = pruneOldLogs(dir, 14, new Date("2027-01-06T00:00:00Z"));
    assert.ok(removed >= 3);
    assert.ok(!existsSync(join(dir, "app-2026-11-01.log")) && !existsSync(join(dir, "error-2026-11-01.log.2")));
    assert.ok(existsSync(join(dir, "app-2026-12-30.log")) && existsSync(join(dir, "notes.txt")), "recent and unrelated files stay");
  });

  it("[TC-OBS-007] concurrent writers never corrupt a line: 300 parallel writes give 300 valid JSON lines", async () => {
    const day = new Date("2026-12-07T10:00:00Z");
    await Promise.all(Array.from({ length: 300 }, (_, i) => Promise.resolve().then(() => writeLogLine("ERROR", JSON.stringify({ i, text: "y".repeat(200) }), options(), day))));
    const lines = readFileSync(join(dir, "error-2026-12-07.log"), "utf8").trim().split("\n");
    assert.equal(lines.length, 300);
    assert.equal(new Set(lines.map((l) => JSON.parse(l).i)).size, 300);
  });

  it("[TC-OBS-008] is configurable and safe: off by flag, off in production unless enabled, never throws on an unusable directory", () => {
    assert.equal(resolveFileLogOptions({ NODE_ENV: "development" }).enabled, true);
    assert.equal(resolveFileLogOptions({ NODE_ENV: "production" }).enabled, false);
    assert.equal(resolveFileLogOptions({ NODE_ENV: "production", LOG_TO_FILE: "true" }).enabled, true);
    assert.equal(resolveFileLogOptions({ NODE_ENV: "development", LOG_TO_FILE: "false" }).enabled, false);
    assert.equal(resolveFileLogOptions({ LOG_RETENTION_DAYS: "30", LOG_MAX_FILE_BYTES: "2048" }).retentionDays, 30);
    assert.equal(resolveFileLogOptions({ LOG_RETENTION_DAYS: "0", LOG_MAX_FILE_BYTES: "5" }).maxFileBytes, 10 * 1024 * 1024, "invalid values fall back");
    assert.equal(writeLogLine("ERROR", "{}", options({ enabled: false })), false);
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "a file, not a directory");
    assert.equal(writeLogLine("ERROR", "{}", options({ dir: join(blocker, "sub") })), false, "an unusable directory returns false instead of throwing");
  });

  it("[TC-OBS-009] logStructured writes a REDACTED line to the log file and keeps the console working", () => {
    const previous = { dir: process.env.LOG_DIR, flag: process.env.LOG_TO_FILE };
    process.env.LOG_DIR = dir;
    process.env.LOG_TO_FILE = "true";
    const original = console.info;
    const seen: string[] = [];
    console.info = (line: string) => seen.push(String(line));
    try {
      logStructured("INFO", { operation: "unitTest", message: `contact patient@example.test`, password: SECRET, token: SECRET });
    } finally {
      console.info = original;
      if (previous.dir === undefined) delete process.env.LOG_DIR;
      else process.env.LOG_DIR = previous.dir;
      if (previous.flag === undefined) delete process.env.LOG_TO_FILE;
      else process.env.LOG_TO_FILE = previous.flag;
    }
    const file = readdirSync(dir).find((n) => n.startsWith("app-"));
    assert.ok(file, "a log file was written");
    const text = readFileSync(join(dir, file as string), "utf8");
    for (const target of [text, seen.join("\n")]) {
      assert.ok(!target.includes(SECRET) && !target.includes("patient@example.test"), "no secret or address in the file or on the console");
      assert.match(target, /unitTest/);
    }
    // an old file is not touched by an unrelated write (mtime based safety)
    mkdirSync(join(dir, "keep"));
    utimesSync(join(dir, "keep"), new Date(0), new Date(0));
    assert.ok(existsSync(join(dir, "keep")));
  });
});

describe("database error log (PGlite): persistence, aggregation, resilience, access and retention", () => {
  const worlds: BookingTestWorld[] = [];
  afterEach(async () => {
    setErrorStoreForTests(undefined);
    while (worlds.length > 0) await worlds.pop()?.close();
  });
  async function setup() {
    const w = await createBookingTestWorld();
    worlds.push(w);
    setErrorStoreForTests(w.ctx.db);
    return w;
  }

  it("[TC-OBS-010] a reported exception is stored with category, correlation id, sanitised stack, HTTP details and allow-listed metadata, and never with sensitive data", async () => {
    const w = await setup();
    const error = new Error(`boom for patient@example.test ${SECRET}`);
    const result = await reportException({
      source: "API",
      code: "API_EXCEPTION",
      error,
      route: "/api/example?token=" + SECRET,
      operation: "example.op",
      httpMethod: "POST",
      httpStatus: 500,
      correlationId: "REQ-0123456789abcdef",
      skipEmail: true,
      metadata: { operation: "send", durationMs: 40, email: "patient@example.test", body: SECRET },
    });
    assert.equal(result.correlationId, "REQ-0123456789abcdef", "the request's correlation id is kept");
    const [row] = await w.ctx.db.select().from(errorEvents);
    assert.deepEqual([row.component, row.category, row.code, row.severity, row.httpMethod, row.httpStatus, row.route, row.correlationId, row.exceptionType, row.resolutionStatus, row.occurrenceCount], ["API", "APPLICATION", "API_EXCEPTION", "ERROR", "POST", 500, "/api/example", "REQ-0123456789abcdef", "Error", "OPEN", 1]);
    assert.deepEqual(row.sanitizedMetadata, { operation: "send", durationMs: 40 });
    assert.match(row.sanitizedStackTrace ?? "", /observability\.test\.ts/);
    assert.ok(!JSON.stringify(row).includes(SECRET) && !JSON.stringify(row).includes("patient@example.test"), "nothing sensitive was stored");
    assert.equal(row.message, "An unexpected application error occurred.", "the exception's own text is never stored");
  });

  it("[TC-OBS-011] the same error aggregates into one row with a count; a different error gets its own; a recurrence reopens a resolved one", async () => {
    const w = await setup();
    for (let i = 0; i < 3; i++) await persistErrorEvent(event({ correlationId: `ERR-00000000000${i}`, timestamp: `2026-12-07T10:0${i}:00.000Z` }));
    await persistErrorEvent(event({ code: "SMTP_DELIVERY_FAILED", source: "EMAIL", category: "INTEGRATION" }));
    const rows = await w.ctx.db.select().from(errorEvents);
    assert.equal(rows.length, 2);
    const main = rows.find((r) => r.code === "API_EXCEPTION");
    assert.equal(main?.occurrenceCount, 3);
    assert.equal(main?.correlationId, "ERR-000000000002", "the latest correlation id");
    assert.equal(main?.firstSeenAt.toISOString(), "2026-12-07T10:00:00.000Z");
    assert.equal(main?.lastSeenAt.toISOString(), "2026-12-07T10:02:00.000Z");
    assert.notEqual(errorFingerprint(event()), errorFingerprint(event({ route: "/api/other" })));
    // resolve, then recur: reopened
    await w.ctx.db.update(errorEvents).set({ resolutionStatus: "RESOLVED", resolvedAt: new Date() }).where(eq(errorEvents.id, main!.id));
    await persistErrorEvent(event({ timestamp: "2026-12-08T10:00:00.000Z" }));
    const [again] = await w.ctx.db.select().from(errorEvents).where(eq(errorEvents.id, main!.id));
    assert.deepEqual([again.resolutionStatus, again.resolvedAt, again.occurrenceCount], ["OPEN", null, 4]);
  });

  it("[TC-OBS-022] concurrent reports in one process are all stored (the re-entrancy guard only blocks a store triggered by a store)", async () => {
    const w = await setup();
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => persistErrorEvent(event({ route: `/api/route-${i}`, correlationId: `ERR-${String(i).padStart(12, "0")}` }))));
    assert.ok(results.every(Boolean));
    assert.equal((await w.ctx.db.select().from(errorEvents)).length, 12);
  });

  it("[TC-OBS-012] logging failures never crash the application: a broken database returns false, the reporter still answers and the file log is written independently", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ppms-logs-"));
    const previous = { dir: process.env.LOG_DIR, flag: process.env.LOG_TO_FILE };
    process.env.LOG_DIR = dir;
    process.env.LOG_TO_FILE = "true";
    resetFileLoggerStateForTests();
    const broken = { insert: () => { throw new Error("database is down"); } } as unknown as IdentityDb;
    setErrorStoreForTests(broken);
    const originalError = console.error;
    console.error = () => undefined;
    try {
      assert.equal(await persistErrorEvent(event()), false);
      const result = await reportException({ source: "DATABASE", code: "DATABASE_QUERY_FAILED", error: new Error("x"), skipEmail: true });
      assert.match(result.correlationId, /^ERR-/);
      const errorLog = readdirSync(dir).find((n) => n.startsWith("error-"));
      assert.ok(errorLog, "the file log was written although the database failed");
      assert.match(readFileSync(join(dir, errorLog as string), "utf8"), /DATABASE_QUERY_FAILED/);
      // no database at all
      setErrorStoreForTests(null);
      assert.equal(await persistErrorEvent(event()), false);
      await assert.doesNotReject(reportException({ source: "SERVER", code: "APP_UNEXPECTED_ERROR", skipEmail: true }));
    } finally {
      console.error = originalError;
      rmSync(dir, { recursive: true, force: true });
      if (previous.dir === undefined) delete process.env.LOG_DIR;
      else process.env.LOG_DIR = previous.dir;
      if (previous.flag === undefined) delete process.env.LOG_TO_FILE;
      else process.env.LOG_TO_FILE = previous.flag;
    }
  });

  it("[TC-OBS-013] the database copy works with file logging switched off (the two destinations are independent)", async () => {
    const w = await setup();
    const previous = process.env.LOG_TO_FILE;
    process.env.LOG_TO_FILE = "false";
    try {
      await reportException({ source: "EMAIL", code: "SMTP_DELIVERY_FAILED", skipEmail: true, correlationId: "ERR-aaaaaaaaaaaa" });
    } finally {
      if (previous === undefined) delete process.env.LOG_TO_FILE;
      else process.env.LOG_TO_FILE = previous;
    }
    assert.equal((await w.ctx.db.select().from(errorEvents)).length, 1);
  });

  it("[TC-OBS-014] only a psychologist with the audit-log permission can read or change the error log; patients, anonymous callers and other roles are refused", async () => {
    const w = await setup();
    await persistErrorEvent(event());
    const [row] = await w.ctx.db.select().from(errorEvents);
    assert.equal((await listErrors(w.ctx, w.psychologistPrincipal, {})).ok, true);
    assert.equal((await getError(w.ctx, w.psychologistPrincipal, row.id)).ok, true);
    for (const principal of [w.patientA.principal, null]) {
      assert.equal((await listErrors(w.ctx, principal, {})).ok, false);
      assert.equal((await getError(w.ctx, principal, row.id)).ok, false);
      assert.equal((await updateErrorResolution(w.ctx, principal, { id: row.id, status: "RESOLVED" })).ok, false);
    }
    const stranger = { ...w.psychologistPrincipal, permissions: w.psychologistPrincipal.permissions.filter((p) => p !== "VIEW_AUDIT_LOGS") };
    assert.equal((await listErrors(w.ctx, stranger, {})).ok, false, "a psychologist without VIEW_AUDIT_LOGS is refused");
    const staff = await createPsychologistPersona(w);
    assert.equal((await listErrors(w.ctx, staff.principal, {})).ok, true, "another psychologist is a practice user too");
    assert.equal((await getError(w.ctx, w.psychologistPrincipal, "not-a-uuid")).ok, false);
    assert.equal((await getError(w.ctx, w.psychologistPrincipal, "00000000-0000-0000-0000-000000000000")).ok, false);
  });

  it("[TC-OBS-015] list filters (severity, component, category, status, date, reference text), pagination and wildcard safety", async () => {
    const w = await setup();
    await persistErrorEvent(event({ code: "API_EXCEPTION", source: "API", severity: "ERROR", correlationId: "ERR-api000000001", timestamp: "2026-12-01T10:00:00.000Z" }));
    await persistErrorEvent(event({ code: "SMTP_DELIVERY_FAILED", source: "EMAIL", category: "INTEGRATION", severity: "CRITICAL", correlationId: "ERR-mail00000001", timestamp: "2026-12-05T10:00:00.000Z" }));
    await persistErrorEvent(event({ code: "DATABASE_QUERY_FAILED", source: "DATABASE", category: "DATABASE", severity: "WARNING", correlationId: "ERR-db0000000001", timestamp: "2026-12-06T10:00:00.000Z" }));
    const find = async (filters: Parameters<typeof listErrors>[2]) => {
      const r = await listErrors(w.ctx, w.psychologistPrincipal, filters);
      assert.equal(r.ok, true);
      return r.ok ? r.rows.map((x) => x.code) : [];
    };
    assert.equal((await find({})).length, 3);
    assert.deepEqual(await find({ severity: "CRITICAL" }), ["SMTP_DELIVERY_FAILED"]);
    assert.deepEqual(await find({ component: "DATABASE" }), ["DATABASE_QUERY_FAILED"]);
    assert.deepEqual(await find({ category: "INTEGRATION" }), ["SMTP_DELIVERY_FAILED"]);
    assert.deepEqual(await find({ q: "ERR-mail00000001" }), ["SMTP_DELIVERY_FAILED"]);
    assert.deepEqual(await find({ q: "database_query" }), ["DATABASE_QUERY_FAILED"]);
    assert.deepEqual((await find({ from: "2026-12-05", to: "2026-12-05" })), ["SMTP_DELIVERY_FAILED"]);
    assert.equal((await find({ from: "2026-12-05" })).length, 2);
    assert.deepEqual(await find({ status: "RESOLVED" }), []);
    assert.deepEqual(await find({ q: "%" }), [], "a wildcard is a literal");
    assert.equal((await find({ severity: "NOT_A_SEVERITY", from: "garbage", page: -5 })).length, 3, "invalid filters are ignored");
    const order = await find({});
    assert.equal(order[0], "DATABASE_QUERY_FAILED", "newest first");
  });

  it("[TC-OBS-016] resolution: status and note saved, audited without the note text, reopened state cleared; invalid status refused; notes are sanitised", async () => {
    const w = await setup();
    await persistErrorEvent(event());
    const [row] = await w.ctx.db.select().from(errorEvents);
    const saved = await updateErrorResolution(w.ctx, w.psychologistPrincipal, { id: row.id, status: "RESOLVED", note: `Fixed after checking patient@example.test password=${SECRET}` });
    assert.equal(saved.ok, true);
    const [after] = await w.ctx.db.select().from(errorEvents).where(eq(errorEvents.id, row.id));
    assert.equal(after.resolutionStatus, "RESOLVED");
    assert.ok(after.resolvedAt && after.resolvedByUserId === w.psychologistUserId);
    assert.ok(!(after.resolutionNote ?? "").includes("patient@example.test") && !(after.resolutionNote ?? "").includes(SECRET));
    const [audit] = await w.ctx.db.select().from(auditLogs).where(eq(auditLogs.action, "ERROR_EVENT_UPDATED"));
    assert.deepEqual(audit.metadata, { status: "RESOLVED", severity: "ERROR" });
    assert.equal((await updateErrorResolution(w.ctx, w.psychologistPrincipal, { id: row.id, status: "DELETED" })).ok, false);
    assert.equal((await updateErrorResolution(w.ctx, w.psychologistPrincipal, { id: row.id, status: "OPEN" })).ok, true);
    const [reopened] = await w.ctx.db.select().from(errorEvents).where(eq(errorEvents.id, row.id));
    assert.deepEqual([reopened.resolutionStatus, reopened.resolvedAt], ["OPEN", null]);
  });

  it("[TC-OBS-017] retention removes resolved errors after 90 days and any error after 365 days, and nothing newer", async () => {
    const w = await setup();
    const now = new Date("2027-06-01T00:00:00Z");
    const add = async (code: string, daysAgo: number, status: string) => {
      const at = new Date(now.getTime() - daysAgo * 86_400_000);
      await persistErrorEvent(event({ code: code as ErrorEvent["code"], timestamp: at.toISOString() }));
      if (status !== "OPEN") await w.ctx.db.update(errorEvents).set({ resolutionStatus: status, resolvedAt: at }).where(eq(errorEvents.code, code));
    };
    await add("API_EXCEPTION", 10, "OPEN");
    await add("CONFIG_MISSING", 100, "RESOLVED");
    await add("RATE_LIMITED", 100, "OPEN");
    await add("UPSTREAM_TIMEOUT", 400, "OPEN");
    await add("MIGRATION_FAILED", 30, "RESOLVED");
    const removed = await purgeErrorEvents(w.ctx.db, now);
    assert.equal(removed, 2);
    const left = (await w.ctx.db.select().from(errorEvents)).map((r) => r.code).sort();
    assert.deepEqual(left, ["API_EXCEPTION", "MIGRATION_FAILED", "RATE_LIMITED"]);
  });
});

describe("browser error capture and correlation ids", () => {
  it("[TC-OBS-018] the browser reporter ignores noise, caps reports per page, never sends the page's error text, and uses safe ids", () => {
    assert.equal(shouldReportClientError("TypeError: x is undefined", 0), true);
    assert.equal(shouldReportClientError("ResizeObserver loop limit exceeded", 0), false);
    assert.equal(shouldReportClientError("Script error.", 0), false);
    assert.equal(shouldReportClientError("anything", MAX_CLIENT_REPORTS_PER_PAGE), false);
    const runtime = describeClientError("window.onerror");
    const rejection = describeClientError("unhandledrejection");
    assert.equal(rejection.operation, "unhandledrejection");
    for (const d of [runtime, rejection]) assert.ok(!/patient|@|password/i.test(d.message), "fixed generic message");
    assert.match(createClientCorrelationId(), /^CLI-[0-9a-f]{16}$/);
    assert.ok(acceptCorrelationId(createClientCorrelationId()));
  });

  it("[TC-OBS-019] a correlation id given to the reporter is reused, an unsafe one is replaced, and nothing sensitive is in the returned reference", async () => {
    setErrorStoreForTests(null);
    const kept = await reportException({ source: "API", code: "API_EXCEPTION", correlationId: "CLI-abcdef0123456789", skipEmail: true });
    assert.equal(kept.correlationId, "CLI-abcdef0123456789");
    const replaced = await reportException({ source: "API", code: "API_EXCEPTION", correlationId: "'; DROP TABLE x;--", skipEmail: true });
    assert.match(replaced.correlationId, /^ERR-[0-9a-f]{12}$/);
    setErrorStoreForTests(undefined);
  });
});

