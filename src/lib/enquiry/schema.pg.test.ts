import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { verifyEnquiryApplicationRole, verifyEnquirySchema } from "@/lib/enquiry/schema-verification";
import { createTestEnquiryKeyring, insertSql, validActivityRow, validEnquiryRow, validRequestRow, type Row } from "@/lib/enquiry/test-support";
import { seedIdentityCatalog } from "@/lib/identity/catalog";
import { DEFAULT_RUNNER_OWNERS, applyIdentityMigrationSql, practiceSchema, type IdentityDb } from "@/lib/identity/db";
import { assertDestructiveTestTarget, resolveDestructiveTestTarget } from "@/lib/identity/destructive-test-guard";
import { verifyPracticeSchema } from "@/lib/identity/schema-verification";

// Destructive tests run only against a validated disposable database (throws otherwise).
const { url, enabled } = resolveDestructiveTestTarget();
const ring = createTestEnquiryKeyring();
const migration = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");
const T1 = "2026-11-30T10:00:00+00:00";
const T2 = "2026-11-30T11:00:00+00:00";
const AUTH = /requires an active user with an authorised role/;
const APP_ROLE = "ppms_test_app_role";
const ATTACKER_ROLE = "ppms_test_attacker_role"; // may UPDATE the activity table, holds no EXECUTE on the redaction function
const RETENTION_ROLE = "ppms_test_retention_role"; // holds EXECUTE on the redaction function and nothing on the tables
const OVERPRIV_ROLE = "ppms_test_overpriv_role";
const OTHER_OWNER_ROLE = "ppms_test_other_owner_role";
const TEST_ROLES = [APP_ROLE, ATTACKER_ROLE, RETENTION_ROLE, OVERPRIV_ROLE, OTHER_OWNER_ROLE];

describe("[TC-ENQ-055] migration 0009 on real PostgreSQL: apply, verify, constraints, guards, privileges, rollback, reapply", { skip: !enabled }, () => {
  let sql: ReturnType<typeof postgres>;
  const people: Record<"psychologist" | "administrator" | "staff" | "patient", string> = {
    psychologist: randomUUID(),
    administrator: randomUUID(),
    staff: randomUUID(),
    patient: randomUUID(),
  };

  const verifyEnquiry = () => verifyEnquirySchema(async (text) => (await sql.unsafe(text)) as unknown as Record<string, unknown>[]);
  const verifyBase = () => verifyPracticeSchema(async (text) => (await sql.unsafe(text)) as unknown as Record<string, unknown>[]);
  const tables = async () => (await sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`).map((r) => r.tablename as string);
  const failing = (report: { checks: { name: string; status: string }[] }) => report.checks.filter((c) => c.status === "FAIL").map((c) => c.name);

  async function insert(table: string, row: Row) {
    const q = insertSql(table, row);
    return sql.unsafe(q.text, q.values as never[]);
  }
  async function refused(promise: PromiseLike<unknown>, pattern: RegExp) {
    await assert.rejects(Promise.resolve(promise), (error: Error) => pattern.test(`${error.message} ${(error as { constraint_name?: string }).constraint_name ?? ""}`));
  }
  const target = (row: Row, table: "enquiries" | "appointment_requests") => ({ table, id: row.id as string, publicId: row.public_id as string });

  async function seedUsers() {
    const now = new Date().toISOString();
    const roleOf = async (name: string) => (await sql`SELECT id FROM roles WHERE name = ${name}`)[0].id as string;
    const roleFor: Record<keyof typeof people, string> = { psychologist: "PSYCHOLOGIST", administrator: "SUPER_ADMIN", staff: "STAFF", patient: "PATIENT" };
    for (const [key, id] of Object.entries(people)) {
      await sql`INSERT INTO users (id, public_id, email, email_normalized, password_hash, status, created_at, updated_at)
                VALUES (${id}, ${`USR-${key}`}, ${`${key}@example.test`}, ${`${key}@example.test`}, 'x', 'ACTIVE', ${now}, ${now})`;
      await sql`INSERT INTO user_roles (user_id, role_id, assigned_at) VALUES (${id}, ${await roleOf(roleFor[key as keyof typeof people])}, ${now})`;
    }
  }

  before(async () => {
    if (!url) return;
    sql = postgres(url, { max: 1, prepare: false });
    assertDestructiveTestTarget(url);
    await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    for (const role of TEST_ROLES) await sql.unsafe(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    await applyIdentityMigrationSql((statement) => sql.unsafe(statement));
    await seedIdentityCatalog(drizzle(sql, { schema: practiceSchema }) as unknown as IdentityDb, new Date());
    await seedUsers();
  });

  after(async () => {
    if (!sql) return;
    // leave the disposable database clean: no tables, no objects, no role
    await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    for (const role of TEST_ROLES) {
      await sql.unsafe(`DROP OWNED BY ${role}`).catch(() => undefined);
      await sql.unsafe(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    }
    const left = await sql`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`;
    assert.equal(left[0].n, 0, "no tables remain after the test");
    await sql.end({ timeout: 5 });
  });

  it("applies cleanly, passes both schema verifications, and no constraint is left NOT VALID", async () => {
    const version = (await sql`SHOW server_version`)[0].server_version;
    assert.match(String(version), /^\d+/);
    assert.deepEqual(failing(await verifyBase()), []);
    assert.deepEqual(failing(await verifyEnquiry()), []);
    assert.deepEqual((await sql`SELECT conname FROM pg_constraint WHERE NOT convalidated`).map((r) => r.conname), []);
    const triggers = await sql`SELECT tgname, tgenabled FROM pg_trigger WHERE NOT tgisinternal AND (tgname LIKE 'enquir%' OR tgname LIKE 'appointment_requests_%')`;
    assert.equal(triggers.length, 10, "0009 and 0010 enquiry and confirmation triggers");
    assert.ok(triggers.every((t) => t.tgenabled === "O"));
  });

  it("enforces ciphertext-only columns, idempotency and the confirmation authorization", async () => {
    await insert("enquiries", validEnquiryRow(ring));
    await refused(insert("enquiries", validEnquiryRow(ring, { full_name_ct: "plain name" })), /enquiries_full_name_ct_format_check|enquiries_required_key_version_check/);
    const first = validEnquiryRow(ring);
    await insert("enquiries", first);
    await refused(insert("enquiries", validEnquiryRow(ring, { idempotency_hash: first.idempotency_hash })), /enquiries_idempotency_hash_uidx/);
    await refused(insert("enquiries", validEnquiryRow(ring, { key_version: 9 })), /enquiries_required_key_version_check/);

    const confirm = (by: string) => validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: by });
    await refused(insert("appointment_requests", confirm(people.staff)), AUTH);
    await refused(insert("appointment_requests", confirm(people.patient)), AUTH);
    await insert("appointment_requests", confirm(people.psychologist));
    await insert("appointment_requests", confirm(people.administrator));
    await refused(insert("appointment_requests", validRequestRow(ring, { age_group: "BELOW_13" })), /appointment_requests_guardian_check/);
    await refused(insert("appointment_requests", validRequestRow(ring, { enquiring_for: "CHILD" })), /appointment_requests_guardian_check/);
  });

  it("the confirmation trigger ignores unrelated updates after the confirmer is suspended, but authorises a changed confirmer", async () => {
    const row = validRequestRow(ring);
    await insert("appointment_requests", row);
    const set = (sets: string, values: unknown[]) => sql.unsafe(`UPDATE appointment_requests SET ${sets} WHERE id = $${values.length + 1}`, [...values, row.id] as never[]);
    await refused(set("status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1, updated_at = $1", [T1, people.staff]), AUTH);
    await set("status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1, updated_at = $1", [T1, people.psychologist]);
    await sql`UPDATE users SET status = 'SUSPENDED' WHERE id = ${people.psychologist}`;
    await set("whatsapp_enabled = true, updated_at = $1", [T2]);
    await set("archived_at = $1, updated_at = $1", [T2]);
    await set("status = 'CLOSED', closed_at = $1, status_changed_at = $1, updated_at = $1", [T2]);
    await refused(set("confirmed_by_user_id = $1", [people.staff]), /confirmation evidence changes only as part of a confirmation/);
    await sql`UPDATE users SET status = 'ACTIVE' WHERE id = ${people.psychologist}`;
  });

  it("assignees and actors are role-checked; status transitions and timestamps are enforced", async () => {
    const enquiry = validEnquiryRow(ring);
    await insert("enquiries", enquiry);
    await refused(sql`UPDATE enquiries SET assigned_to_user_id = ${people.patient} WHERE id = ${enquiry.id as string}`, AUTH);
    await sql`UPDATE enquiries SET assigned_to_user_id = ${people.staff} WHERE id = ${enquiry.id as string}`;
    await refused(insert("enquiry_activities", validActivityRow(ring, target(enquiry, "enquiries"), people.patient)), AUTH);
    await insert("enquiry_activities", validActivityRow(ring, target(enquiry, "enquiries"), people.staff));
    await sql`UPDATE enquiries SET status = 'CONTACTED', status_changed_at = ${T1}, updated_at = ${T1} WHERE id = ${enquiry.id as string}`;
    await refused(sql`UPDATE enquiries SET status = 'NEW', status_changed_at = ${T2} WHERE id = ${enquiry.id as string}`, /invalid enquiry status change/);
    await refused(sql`UPDATE enquiries SET updated_at = '2026-11-29T00:00:00+00:00' WHERE id = ${enquiry.id as string}`, /updated_at cannot move backwards/);
    await refused(sql`UPDATE enquiries SET public_id = 'ENQ-ZZZZ2345' WHERE id = ${enquiry.id as string}`, /identifiers are immutable/);
  });

  it("[TC-ENQ-063] UPDATE, DELETE and TRUNCATE of activities are refused on real PostgreSQL (TRUNCATE also with CASCADE and on the parents)", async () => {
    const parent = validEnquiryRow(ring);
    await insert("enquiries", parent);
    await insert("enquiry_activities", validActivityRow(ring, target(parent, "enquiries"), people.administrator, { activity_type: "NOTE" }));
    const before = Number((await sql`SELECT count(*)::int AS n FROM enquiry_activities`)[0].n);
    await refused(sql`UPDATE enquiry_activities SET to_status = 'X'`, /append-only/);
    await refused(sql`DELETE FROM enquiry_activities`, /append-only/);
    await refused(sql.unsafe("TRUNCATE enquiry_activities"), /cannot be truncated/);
    await refused(sql.unsafe("TRUNCATE enquiry_activities, enquiries CASCADE"), /cannot be truncated/);
    await refused(sql.unsafe("TRUNCATE enquiries CASCADE"), /cannot be truncated/);
    await refused(sql.unsafe("TRUNCATE appointment_requests CASCADE"), /cannot be truncated/);
    assert.equal(Number((await sql`SELECT count(*)::int AS n FROM enquiry_activities`)[0].n), before, "nothing was removed");
  });

  it("[TC-ENQ-076] redaction cannot be reached by claiming an administrator's identity: adversarial roles on real PostgreSQL (S1-05)", async () => {
    const parent = validEnquiryRow(ring);
    await insert("enquiries", parent);
    const note = validActivityRow(ring, target(parent, "enquiries"), people.staff, { activity_type: "NOTE" });
    await insert("enquiry_activities", note);
    for (const role of [ATTACKER_ROLE, RETENTION_ROLE]) await sql.unsafe(`CREATE ROLE ${role} NOLOGIN`);
    await sql.unsafe(`GRANT USAGE ON SCHEMA public TO ${ATTACKER_ROLE}, ${RETENTION_ROLE}`);
    await sql.unsafe(`GRANT SELECT, INSERT, UPDATE ON enquiry_activities TO ${ATTACKER_ROLE}`);
    await sql.unsafe(`GRANT EXECUTE ON FUNCTION enquiry_activity_redact_note(uuid, uuid) TO ${RETENTION_ROLE}`);
    const as = (role: string, fn: (tx: postgres.TransactionSql) => Promise<unknown>) =>
      sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL SESSION AUTHORIZATION ${role}`);
        return fn(tx);
      });
    const redactedRows = async () => Number((await sql`SELECT count(*)::int AS n FROM enquiry_activities WHERE id = ${note.id as string} AND note_ct IS NULL`)[0].n);

    // 1. the old route: a role that may UPDATE sets the session variable to an active administrator and updates
    await refused(
      as(ATTACKER_ROLE, async (tx) => {
        await tx.unsafe(`SELECT set_config('ppms.enquiry_redaction_actor', '${people.administrator}', true)`);
        return tx.unsafe("UPDATE enquiry_activities SET note_ct = NULL, key_version = NULL, redacted_at = now() WHERE id = $1", [note.id as string] as never[]);
      }),
      /append-only/,
    );
    // 2. the attacker cannot call the function, cannot DELETE, cannot widen its own rights, cannot become the owner
    await refused(as(ATTACKER_ROLE, (tx) => tx`SELECT enquiry_activity_redact_note(${note.id as string}::uuid, ${people.administrator}::uuid)`), /permission denied/);
    await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe("DELETE FROM enquiry_activities")), /permission denied|append-only/);
    await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe("TRUNCATE enquiry_activities")), /permission denied/);
    await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe(`GRANT EXECUTE ON FUNCTION enquiry_activity_redact_note(uuid, uuid) TO ${ATTACKER_ROLE}`)), /permission denied|must be owner|no privileges/);
    await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe("ALTER TABLE enquiry_activities DISABLE TRIGGER enquiry_activities_no_update")), /must be owner/);
    const owner = String((await sql`SELECT current_user AS u`)[0].u);
    await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe(`SET ROLE ${owner}`)), /permission denied/);
    await refused(as(ATTACKER_ROLE, (tx) => tx.unsafe("CREATE OR REPLACE FUNCTION enquiry_activities_immutable() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql")), /permission denied|must be owner/);
    assert.equal(await redactedRows(), 0, "the note is untouched after every attack");
    assert.equal(Number((await sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'ENQUIRY_ACTIVITY_NOTE_REDACTED'`)[0].n), 0, "no audit row was forged");

    // 3. the retention role has EXECUTE only: no direct table access, and the claimed administrator must be real and active
    await refused(as(RETENTION_ROLE, (tx) => tx.unsafe("UPDATE enquiry_activities SET to_status = 'X'")), /permission denied/);
    await refused(as(RETENTION_ROLE, (tx) => tx.unsafe("SELECT note_ct FROM enquiry_activities")), /permission denied/);
    await refused(as(RETENTION_ROLE, (tx) => tx`SELECT enquiry_activity_redact_note(${note.id as string}::uuid, ${people.staff}::uuid)`), AUTH);
    await refused(as(RETENTION_ROLE, (tx) => tx`SELECT enquiry_activity_redact_note(${note.id as string}::uuid, ${people.psychologist}::uuid)`), AUTH);
    await refused(as(RETENTION_ROLE, (tx) => tx`SELECT enquiry_activity_redact_note(${note.id as string}::uuid, ${randomUUID()}::uuid)`), AUTH);
    await refused(as(RETENTION_ROLE, (tx) => tx`SELECT enquiry_activity_redact_note(${randomUUID()}::uuid, ${people.administrator}::uuid)`), /not found or already redacted/);
    assert.equal(await redactedRows(), 0);

    // 4. the permitted path: authorised login role, active administrator; it is audited with the authenticated database role
    await as(RETENTION_ROLE, (tx) => tx`SELECT enquiry_activity_redact_note(${note.id as string}::uuid, ${people.administrator}::uuid)`);
    const after = (await sql`SELECT note_ct, key_version, redacted_at, activity_type, actor_user_id FROM enquiry_activities WHERE id = ${note.id as string}`)[0];
    assert.equal(after.note_ct, null);
    assert.equal(after.key_version, null);
    assert.ok(after.redacted_at);
    assert.equal(after.activity_type, "NOTE");
    assert.equal(after.actor_user_id, people.staff, "the original actor is unchanged");
    const audit = await sql`SELECT actor_user_id, target_id, metadata FROM audit_logs WHERE action = 'ENQUIRY_ACTIVITY_NOTE_REDACTED'`;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actor_user_id, people.administrator);
    assert.equal(audit[0].target_id, note.id);
    assert.deepEqual(audit[0].metadata, { mechanism: "definer_function", db_role: RETENTION_ROLE, identity_source: "application_asserted" });
    // an already-redacted record cannot be redacted again or changed
    await refused(as(RETENTION_ROLE, (tx) => tx`SELECT enquiry_activity_redact_note(${note.id as string}::uuid, ${people.administrator}::uuid)`), /not found or already redacted/);
    await refused(sql`UPDATE enquiry_activities SET to_status = 'X' WHERE id = ${note.id as string}`, /append-only/);

    // 5. the superuser/owner connection itself is NOT an authorised redaction path (same login role as the owner)
    const second = validActivityRow(ring, target(parent, "enquiries"), people.staff, { activity_type: "NOTE" });
    await insert("enquiry_activities", second);
    await refused(sql`SELECT enquiry_activity_redact_note(${second.id as string}::uuid, ${people.administrator}::uuid)`, /append-only/);
  });

  it("the verification detects a redaction function owned by a different role than the tables (the trigger would then fail closed)", async () => {
    await sql.unsafe(`CREATE ROLE ${OTHER_OWNER_ROLE} NOLOGIN`);
    await sql.unsafe(`ALTER FUNCTION enquiry_activity_redact_note(uuid, uuid) OWNER TO ${OTHER_OWNER_ROLE}`);
    assert.deepEqual(failing(await verifyEnquiry()), ["owner:redaction-function-matches-table-owner"]);
    const owner = String((await sql`SELECT current_user AS u`)[0].u);
    await sql.unsafe(`ALTER FUNCTION enquiry_activity_redact_note(uuid, uuid) OWNER TO ${owner}`);
    assert.deepEqual(failing(await verifyEnquiry()), []);
  });

  it("[TC-ENQ-078] the application-role verification passes a least-privilege role and fails an over-privileged role, a superuser and the owner", async () => {
    await sql.unsafe(`CREATE ROLE ${APP_ROLE} NOLOGIN`);
    await sql.unsafe(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
    await sql.unsafe(`GRANT SELECT, INSERT, UPDATE ON enquiries, appointment_requests, data_key_registry TO ${APP_ROLE}`);
    await sql.unsafe(`GRANT SELECT, INSERT ON enquiry_activities TO ${APP_ROLE}`);
    const check = (role: string) => verifyEnquiryApplicationRole(async (text) => (await sql.unsafe(text)) as unknown as Record<string, unknown>[], role);
    assert.deepEqual(failing(await check(APP_ROLE)), [], "SELECT/INSERT on activities and SELECT/INSERT/UPDATE on records is accepted");

    await sql.unsafe(`CREATE ROLE ${OVERPRIV_ROLE} NOLOGIN`);
    await sql.unsafe(`GRANT USAGE ON SCHEMA public TO ${OVERPRIV_ROLE}`);
    await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE, TRIGGER ON enquiry_activities TO ${OVERPRIV_ROLE}`);
    await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON enquiries TO ${OVERPRIV_ROLE}`);
    await sql.unsafe(`GRANT EXECUTE ON FUNCTION enquiry_activity_redact_note(uuid, uuid) TO ${OVERPRIV_ROLE}`);
    assert.deepEqual(failing(await check(OVERPRIV_ROLE)).sort(), [
      "role:cannot-execute-redaction",
      "role:no-delete:enquiries",
      "role:no-delete:enquiry_activities",
      "role:no-trigger:enquiry_activities",
      "role:no-update:enquiry_activities",
    ]);

    const owner = String((await sql`SELECT current_user AS u`)[0].u);
    const asOwner = failing(await check(owner));
    assert.ok(asOwner.includes("role:not-owner-of-enquiry-objects"));
    assert.ok(asOwner.includes("role:cannot-execute-redaction") || asOwner.includes("role:no-truncate:enquiries"));
    assert.ok((await check("no_such_role_here")).status === "FAIL");
    // membership in the owner role is also refused
    await sql.unsafe(`GRANT ${owner} TO ${OVERPRIV_ROLE}`).catch(() => undefined);
    const member = failing(await check(OVERPRIV_ROLE));
    assert.ok(member.includes(`role:not-member-of-owner:${owner}`), "a member of the owner role could bypass the triggers");
    await sql.unsafe(`REVOKE ${owner} FROM ${OVERPRIV_ROLE}`).catch(() => undefined);
  });

  it("[TC-ENQ-063] privileges: PUBLIC has no TRUNCATE and cannot run redaction; the least-privilege role is held to the append-only rules", async () => {
    assert.deepEqual(failing(await verifyEnquiry()), []);
    const parent = validEnquiryRow(ring);
    await insert("enquiries", parent);
    const activity = validActivityRow(ring, target(parent, "enquiries"), people.administrator, { activity_type: "NOTE" });
    await insert("enquiry_activities", activity);
    const asApp = (fn: (tx: postgres.TransactionSql) => Promise<unknown>) =>
      sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL SESSION AUTHORIZATION ${APP_ROLE}`);
        return fn(tx);
      });
    await refused(asApp((tx) => tx.unsafe("TRUNCATE enquiry_activities")), /permission denied/);
    await refused(asApp((tx) => tx.unsafe("TRUNCATE enquiries CASCADE")), /permission denied/);
    await refused(asApp((tx) => tx.unsafe("UPDATE enquiry_activities SET to_status = 'X'")), /permission denied/);
    await refused(asApp((tx) => tx.unsafe("DELETE FROM enquiry_activities")), /permission denied/);
    await refused(asApp((tx) => tx`SELECT enquiry_activity_redact_note(${activity.id as string}::uuid, ${people.administrator}::uuid)`), /permission denied/);
    const next = insertSql("enquiry_activities", validActivityRow(ring, target(parent, "enquiries"), people.staff));
    await asApp((tx) => tx.unsafe(next.text, next.values as never[])); // ordinary inserts still work
    await asApp((tx) => tx.unsafe("UPDATE enquiries SET whatsapp_enabled = false WHERE id = $1", [parent.id as string] as never[]));
  });

  it("schema verification catches a disabled trigger and a PUBLIC TRUNCATE grant on real PostgreSQL", async () => {
    await sql.unsafe("ALTER TABLE enquiry_activities DISABLE TRIGGER enquiry_activities_no_update");
    assert.deepEqual(failing(await verifyEnquiry()), ["trigger-enabled:enquiry_activities_no_update"]);
    await sql.unsafe("ALTER TABLE enquiry_activities ENABLE TRIGGER enquiry_activities_no_update");
    await sql.unsafe("GRANT TRUNCATE ON enquiries TO PUBLIC");
    assert.deepEqual(failing(await verifyEnquiry()), ["privilege:public-has-no-truncate"]);
    await sql.unsafe("REVOKE TRUNCATE ON enquiries FROM PUBLIC");
    assert.deepEqual(failing(await verifyEnquiry()), []);
  });

  it("rolls back in order (0010 then 0009) to the previous schema, leaves existing tables and data intact, and re-applies identically", async () => {
    // 0011 changes functions only, so its down file works even though evidence exists, and re-applies
    await sql.unsafe(migration("0012_s2a_history_insert_guard_owner.down.sql"));
    await sql.unsafe(migration("0011_s2a_audit_metadata_identity_hardening.down.sql"));
    await sql.unsafe(migration("0011_s2a_audit_metadata_identity_hardening.sql"));
    await sql.unsafe(migration("0012_s2a_history_insert_guard_owner.sql"));
    // the database now holds audit rows written after 0010, so the guarded down file must refuse here
    await assert.rejects(sql.unsafe(migration("0010_audit_integrity_confirmation_history.down.sql")), /refusing to drop/);
    // rebuild a clean schema (users and roles only, no audit rows) on which the rollback is allowed
    await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    await applyIdentityMigrationSql((statement) => sql.unsafe(statement));
    await seedIdentityCatalog(drizzle(sql, { schema: practiceSchema }) as unknown as IdentityDb, new Date());
    for (const role of [APP_ROLE, ATTACKER_ROLE, RETENTION_ROLE, OVERPRIV_ROLE, OTHER_OWNER_ROLE]) await sql.unsafe(`DROP OWNED BY ${role}`).catch(() => undefined);
    for (const role of TEST_ROLES) await sql.unsafe(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    await seedUsers();

    const before = await tables();
    const fresh = ["appointment_requests", "appointment_request_confirmations", "data_key_registry", "enquiries", "enquiry_activities"];
    for (const table of fresh) assert.ok(before.includes(table));
    const functions = async () =>
      (await sql`SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' ORDER BY 1`).map((r) => r.proname as string);
    const triggersNow = async () => (await sql`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1`).map((r) => r.tgname as string);
    const functionsBefore = await functions();
    const triggersBefore = await triggersNow();

    await sql.unsafe(migration("0010_audit_integrity_confirmation_history.down.sql"));
    assert.ok(!(await tables()).includes("appointment_request_confirmations"));
    assert.ok(!(await triggersNow()).some((name) => /^audit_logs_/.test(name)));
    await sql.unsafe(migration("0009_enquiry_core.down.sql"));
    const after = await tables();
    assert.deepEqual(after, before.filter((t) => !fresh.includes(t)));
    assert.equal(Number((await sql`SELECT count(*)::int AS n FROM users`)[0].n), 4, "existing data untouched by the rollback");
    assert.deepEqual(failing(await verifyBase()), [], "the pre-0009 schema still verifies");
    assert.ok(!(await functions()).some((name) => /^enquiry_|^appointment_requests_confirmation_|^audit_/.test(name)));

    await sql.unsafe(migration("0009_enquiry_core.sql"));
    await sql.unsafe(migration("0010_audit_integrity_confirmation_history.sql"));
    await sql.unsafe(migration("0011_s2a_audit_metadata_identity_hardening.sql"));
    await sql.unsafe(migration("0012_s2a_history_insert_guard_owner.sql"));
    assert.deepEqual(await tables(), before);
    assert.deepEqual(await triggersNow(), triggersBefore);
    await sql.unsafe(migration("0009_enquiry_core.sql")); // idempotent re-runs
    await sql.unsafe(migration("0010_audit_integrity_confirmation_history.sql"));
    await sql.unsafe(migration("0011_s2a_audit_metadata_identity_hardening.sql"));
    await sql.unsafe(migration("0012_s2a_history_insert_guard_owner.sql"));
    assert.deepEqual(await functions(), functionsBefore);
    assert.deepEqual(failing(await verifyEnquiry()), []);
  });

  it("[TC-ENQ-066] bidx_key_version is required (no default) and changes only together with re-generated indexes, on real PostgreSQL", async () => {
    const omitted = validEnquiryRow(ring);
    delete (omitted as Record<string, unknown>).bidx_key_version;
    await refused(insert("enquiries", omitted), /bidx_key_version|null value/);
    const row = validEnquiryRow(ring);
    await insert("enquiries", row);
    await refused(sql`UPDATE enquiries SET bidx_key_version = 2 WHERE id = ${row.id as string}`, /re-generated blind indexes/);
    const other = validEnquiryRow(createTestEnquiryKeyring());
    await sql`UPDATE enquiries SET bidx_key_version = 2, mobile_bidx = ${other.mobile_bidx as string} WHERE id = ${row.id as string}`;
    assert.equal(Number((await sql`SELECT bidx_key_version AS v FROM enquiries WHERE id = ${row.id as string}`)[0].v), 2);
  });

  it("the runner scope (identity and appointments only) creates no enquiry objects on a fresh schema", async () => {
    await sql.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await applyIdentityMigrationSql((statement) => sql.unsafe(statement), DEFAULT_RUNNER_OWNERS);
    const present = await tables();
    assert.ok(present.includes("appointments"));
    assert.ok(!present.some((name) => /enquir|appointment_requests|data_key_registry/.test(name)));
    assert.deepEqual(failing(await verifyBase()), []);
    assert.ok(failing(await verifyEnquiry()).includes("table:enquiries"), "enquiry verification fails when 0009 was not applied");
  });
});
