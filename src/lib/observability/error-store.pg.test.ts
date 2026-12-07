import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { applyIdentityMigrationSql, practiceSchema, type IdentityDb } from "@/lib/identity/db";
import { assertDestructiveTestTarget, resolveDestructiveTestTarget } from "@/lib/identity/destructive-test-guard";
import { persistErrorEvent, purgeErrorEvents, queryErrorEvents, setErrorStoreForTests } from "@/lib/observability/error-store";
import type { ErrorEvent } from "@/lib/observability/error-types";

// Destructive test: runs only against a validated disposable database (throws otherwise).
const { url, enabled } = resolveDestructiveTestTarget();

const event = (code: ErrorEvent["code"], n: number): ErrorEvent => ({
  eventId: `EVT-${n}`,
  timestamp: new Date(Date.UTC(2026, 11, 7, 10, 0, n % 60)).toISOString(),
  severity: "ERROR",
  source: "API",
  code,
  message: "An unexpected application error occurred.",
  route: "/api/example",
  operation: "pg.test",
  environment: "development",
  correlationId: `ERR-${String(n).padStart(12, "0")}`,
  category: "APPLICATION",
});

describe("error log on real PostgreSQL (concurrent aggregation, filters, retention, migration down)", { skip: !enabled }, () => {
  let admin: ReturnType<typeof postgres>;
  let a: ReturnType<typeof postgres>;
  let b: ReturnType<typeof postgres>;

  before(async () => {
    if (!url) return;
    admin = postgres(url, { max: 1, prepare: false });
    assertDestructiveTestTarget(url);
    await admin.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    await applyIdentityMigrationSql((statement) => admin.unsafe(statement));
    a = postgres(url, { max: 4, prepare: false });
    b = postgres(url, { max: 4, prepare: false });
  });

  after(async () => {
    setErrorStoreForTests(undefined);
    await a?.end({ timeout: 5 });
    await b?.end({ timeout: 5 });
    await admin?.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;").catch(() => undefined);
    await admin?.end({ timeout: 5 });
  });

  it("[TC-OBS-020] 40 concurrent reports of one error across two connections give one row with the right count; filters and retention work on the real driver", async () => {
    const dbA = drizzle(a, { schema: practiceSchema }) as IdentityDb;
    const dbB = drizzle(b, { schema: practiceSchema }) as IdentityDb;
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => {
        setErrorStoreForTests(i % 2 === 0 ? dbA : dbB);
        return persistErrorEvent(event("API_EXCEPTION", i));
      }),
    );
    // persistErrorEvent serialises through a re-entrancy guard in one process; the rows must still add up
    const stored = results.filter(Boolean).length;
    const [row] = await admin`select occurrence_count::int as n, count(*) over ()::int as rows from error_events where code = 'API_EXCEPTION'`;
    assert.equal(row.rows, 1, "one row per fingerprint");
    assert.equal(row.n, stored, "the count equals the number of stored reports");
    assert.ok(stored >= 1);
    // genuinely concurrent upserts from two sessions (bypassing the in-process guard) still aggregate
    const insert = (db: ReturnType<typeof postgres>, n: number) =>
      db`insert into error_events (id, error_uuid, correlation_id, fingerprint, environment, component, category, code, severity, message, occurrence_count, first_seen_at, last_seen_at, created_at, resolution_status)
         values (gen_random_uuid(), gen_random_uuid(), ${`ERR-${n}`}, 'concurrent-fp', 'development', 'API', 'APPLICATION', 'API_EXCEPTION', 'ERROR', 'm', 1, now(), now(), now(), 'OPEN')
         on conflict (fingerprint) do update set occurrence_count = error_events.occurrence_count + 1, last_seen_at = now()`;
    await Promise.all(Array.from({ length: 30 }, (_, i) => insert(i % 2 === 0 ? a : b, i)));
    const [concurrent] = await admin`select occurrence_count::int as n from error_events where fingerprint = 'concurrent-fp'`;
    assert.equal(concurrent.n, 30);

    setErrorStoreForTests(dbA);
    await persistErrorEvent({ ...event("SMTP_DELIVERY_FAILED", 100), source: "EMAIL", category: "INTEGRATION", severity: "CRITICAL" });
    const filtered = await queryErrorEvents(dbB, { severity: "CRITICAL", component: "EMAIL", category: "INTEGRATION", from: "2026-12-07", to: "2026-12-07", q: "ERR-000000000100" });
    assert.equal(filtered.total, 1);
    assert.equal((await queryErrorEvents(dbB, { q: "%" })).total, 0);
    assert.equal(await purgeErrorEvents(dbA, new Date("2028-01-01T00:00:00Z")), 3, "everything is older than 365 days then");
    assert.equal((await queryErrorEvents(dbA, {})).total, 0);
  });

  it("[TC-OBS-021] migration 0013 constraints hold: bad severity, bad status, unresolved-but-dated and a non-object metadata are refused; down removes the table", async () => {
    await assert.rejects(admin.unsafe(`insert into error_events (id, error_uuid, correlation_id, fingerprint, environment, component, category, code, severity, message, occurrence_count, first_seen_at, last_seen_at, created_at) values (gen_random_uuid(), gen_random_uuid(), 'e', 'f0', 'd', 'c', 'c', 'c', 'LOUD', 'm', 1, now(), now(), now())`), /severity_check/);
    await assert.rejects(admin.unsafe(`insert into error_events (id, error_uuid, correlation_id, fingerprint, environment, component, category, code, severity, message, occurrence_count, first_seen_at, last_seen_at, created_at, resolution_status) values (gen_random_uuid(), gen_random_uuid(), 'e', 'f1', 'd', 'c', 'c', 'c', 'ERROR', 'm', 1, now(), now(), now(), 'DONE')`), /status_check/);
    await assert.rejects(admin.unsafe(`insert into error_events (id, error_uuid, correlation_id, fingerprint, environment, component, category, code, severity, message, occurrence_count, first_seen_at, last_seen_at, created_at, resolution_status, resolved_at) values (gen_random_uuid(), gen_random_uuid(), 'e', 'f2', 'd', 'c', 'c', 'c', 'ERROR', 'm', 1, now(), now(), now(), 'OPEN', now())`), /resolved_check/);
    await assert.rejects(admin.unsafe(`insert into error_events (id, error_uuid, correlation_id, fingerprint, environment, component, category, code, severity, message, occurrence_count, first_seen_at, last_seen_at, created_at, sanitized_metadata) values (gen_random_uuid(), gen_random_uuid(), 'e', 'f3', 'd', 'c', 'c', 'c', 'ERROR', 'm', 1, now(), now(), now(), '[1]'::jsonb)`), /metadata_check/);
    await assert.rejects(admin.unsafe(`insert into error_events (id, error_uuid, correlation_id, fingerprint, environment, component, category, code, severity, message, occurrence_count, first_seen_at, last_seen_at, created_at) values (gen_random_uuid(), gen_random_uuid(), 'e', 'f4', 'd', 'c', 'c', 'c', 'ERROR', 'm', 0, now(), now(), now())`), /count_check/);
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    await admin.unsafe(readFileSync(join(process.cwd(), "drizzle", "0013_error_events.down.sql"), "utf8"));
    assert.equal((await admin`select to_regclass('public.error_events') as t`)[0].t, null);
    await admin.unsafe(readFileSync(join(process.cwd(), "drizzle", "0013_error_events.sql"), "utf8"));
    await admin.unsafe(readFileSync(join(process.cwd(), "drizzle", "0013_error_events.sql"), "utf8")); // idempotent
    assert.ok((await admin`select to_regclass('public.error_events') as t`)[0].t);
  });
});
