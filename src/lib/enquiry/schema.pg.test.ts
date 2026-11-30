import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { createTestEnquiryKeyring, validEnquiryRow, validRequestRow, insertSql, type Row } from "@/lib/enquiry/test-support";
import { seedIdentityCatalog } from "@/lib/identity/catalog";
import { applyIdentityMigrationSql, practiceSchema, type IdentityDb } from "@/lib/identity/db";
import { assertDestructiveTestTarget, resolveDestructiveTestTarget } from "@/lib/identity/destructive-test-guard";
import { verifyPracticeSchema } from "@/lib/identity/schema-verification";

// Destructive tests run only against a validated disposable database (throws otherwise).
const { url, enabled } = resolveDestructiveTestTarget();
const ring = createTestEnquiryKeyring();
const migration = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");

describe("[TC-ENQ-055] migration 0009 on real PostgreSQL: apply, verify, constraints, rollback, reapply", { skip: !enabled }, () => {
  let sql: ReturnType<typeof postgres>;
  const people: Record<"psychologist" | "administrator" | "staff" | "patient", string> = {
    psychologist: randomUUID(),
    administrator: randomUUID(),
    staff: randomUUID(),
    patient: randomUUID(),
  };

  const verify = () => verifyPracticeSchema(async (text) => (await sql.unsafe(text)) as unknown as Record<string, unknown>[], { includeEnquiry: true });
  const tables = async () =>
    (await sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`).map((r) => r.tablename as string);

  async function insert(table: string, row: Row) {
    const q = insertSql(table, row);
    return sql.unsafe(q.text, q.values as never[]);
  }
  async function refused(promise: Promise<unknown>, pattern: RegExp) {
    await assert.rejects(promise, (error: Error) => pattern.test(`${error.message} ${(error as { constraint_name?: string }).constraint_name ?? ""}`));
  }

  before(async () => {
    if (!url) return;
    sql = postgres(url, { max: 1, prepare: false });
    assertDestructiveTestTarget(url);
    await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    await applyIdentityMigrationSql((statement) => sql.unsafe(statement));
    await seedIdentityCatalog(drizzle(sql, { schema: practiceSchema }) as unknown as IdentityDb, new Date());
    const now = new Date().toISOString();
    const roleOf = async (name: string) => (await sql`SELECT id FROM roles WHERE name = ${name}`)[0].id as string;
    const roleFor: Record<keyof typeof people, string> = { psychologist: "PSYCHOLOGIST", administrator: "SUPER_ADMIN", staff: "STAFF", patient: "PATIENT" };
    for (const [key, id] of Object.entries(people)) {
      await sql`INSERT INTO users (id, public_id, email, email_normalized, password_hash, status, created_at, updated_at)
                VALUES (${id}, ${`USR-${key}`}, ${`${key}@example.test`}, ${`${key}@example.test`}, 'x', 'ACTIVE', ${now}, ${now})`;
      await sql`INSERT INTO user_roles (user_id, role_id, assigned_at) VALUES (${id}, ${await roleOf(roleFor[key as keyof typeof people])}, ${now})`;
    }
  });

  after(async () => {
    await sql?.end({ timeout: 5 });
  });

  it("applies cleanly, passes schema verification including the enquiry checks, and 0009 is validated (no NOT VALID left)", async () => {
    const report = await verify();
    assert.deepEqual(report.checks.filter((c) => c.status === "FAIL").map((c) => c.name), []);
    assert.equal(report.status, "PASS");
    const notValid = await sql`SELECT conname FROM pg_constraint WHERE NOT convalidated`;
    assert.deepEqual(notValid.map((r) => r.conname), []);
    const idx = await sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE ANY (ARRAY['enquiries_%', 'appointment_requests_%', 'enquiry_activities_%'])`;
    assert.ok(idx.length >= 16);
  });

  it("enforces ciphertext-only columns, idempotency and the confirmation authorization on real PostgreSQL", async () => {
    await insert("enquiries", validEnquiryRow(ring));
    await refused(insert("enquiries", validEnquiryRow(ring, { full_name_ct: "plain name" })), /enquiries_full_name_ct_format_check/);
    const first = validEnquiryRow(ring);
    await insert("enquiries", first);
    await refused(insert("enquiries", validEnquiryRow(ring, { idempotency_hash: first.idempotency_hash })), /enquiries_idempotency_hash_uidx/);

    const confirmedAt = "2026-11-30T10:00:00+00:00";
    const confirm = (by: string) => validRequestRow(ring, { status: "CONFIRMED", confirmed_at: confirmedAt, confirmed_by_user_id: by });
    await refused(insert("appointment_requests", confirm(people.staff)), /requires an active administrator or psychologist/);
    await refused(insert("appointment_requests", confirm(people.patient)), /requires an active administrator or psychologist/);
    await insert("appointment_requests", confirm(people.psychologist));
    await insert("appointment_requests", confirm(people.administrator));
    await refused(insert("appointment_requests", validRequestRow(ring, { age_group: "BELOW_13" })), /appointment_requests_guardian_check/);
    await refused(insert("appointment_requests", validRequestRow(ring, { enquiring_for: "CHILD" })), /appointment_requests_guardian_check/);
  });

  it("activities have one parent and are append-only on real PostgreSQL", async () => {
    const parent = validEnquiryRow(ring);
    await insert("enquiries", parent);
    const activity = (over: Row = {}): Row => ({
      id: randomUUID(), enquiry_id: parent.id as string, appointment_request_id: null, activity_type: "CALL_ATTEMPT",
      note_ct: null, from_status: null, to_status: null, actor_user_id: people.administrator, created_at: "2026-11-30T10:00:00+00:00", ...over,
    });
    await insert("enquiry_activities", activity());
    await refused(insert("enquiry_activities", activity({ enquiry_id: null })), /enquiry_activities_one_parent_check/);
    await refused(sql`UPDATE enquiry_activities SET to_status = 'X'`, /append-only/);
    await refused(sql`DELETE FROM enquiry_activities`, /append-only/);
  });

  it("rolls back to the previous schema, leaves existing tables intact, and re-applies identically", async () => {
    const before = await tables();
    const fresh = ["appointment_requests", "data_key_registry", "enquiries", "enquiry_activities"];
    for (const table of fresh) assert.ok(before.includes(table));
    await sql.unsafe(migration("0009_enquiry_core.down.sql"));
    const after = await tables();
    assert.deepEqual(after, before.filter((t) => !fresh.includes(t)));
    const rowCount = Number((await sql`SELECT count(*)::int AS n FROM users`)[0].n);
    assert.equal(rowCount, 4, "existing data untouched by the rollback");
    const base = await verifyPracticeSchema(async (text) => (await sql.unsafe(text)) as unknown as Record<string, unknown>[]);
    assert.equal(base.status, "PASS", "the pre-0009 schema still verifies");
    await sql.unsafe(migration("0009_enquiry_core.sql"));
    assert.deepEqual(await tables(), before);
    await sql.unsafe(migration("0009_enquiry_core.sql")); // idempotent re-run
    assert.equal((await verify()).status, "PASS");
  });
});
