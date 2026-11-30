import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  createTestEnquiryKeyring,
  insertSql,
  sealFor,
  validEnquiryRow,
  validRequestRow,
  withEmail,
  type Row,
} from "@/lib/enquiry/test-support";
import { verifyPracticeSchema } from "@/lib/identity/schema-verification";
import { createPsychologistPersona, createQaWorld, type QaWorld } from "@/lib/testing/factories";

type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; exec: (sql: string) => Promise<unknown> };

const ring = createTestEnquiryKeyring();
const migration = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");

describe("migration 0009 database constraints (PGlite, synthetic data)", () => {
  let world: QaWorld | undefined;
  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  async function setup() {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;
    const insert = (table: string, row: Row) => {
      const q = insertSql(table, row);
      return client.query(q.text, q.values);
    };
    return { w: world, client, insert };
  }

  async function refused(promise: Promise<unknown>, constraint: RegExp | string) {
    await assert.rejects(promise, (error: Error) => {
      const text = `${error.message} ${(error as { constraint?: string }).constraint ?? ""}`;
      return typeof constraint === "string" ? text.includes(constraint) : constraint.test(text);
    });
  }

  it("[TC-ENQ-050] accepts a valid enquiry and a valid request, and stores only ciphertext and hashes in the personal columns", async () => {
    const { client, insert } = await setup();
    const enquiry = withEmail(ring, "enquiries", validEnquiryRow(ring, { preferred_contact_method: "EMAIL" }));
    await insert("enquiries", enquiry);
    await insert("appointment_requests", validRequestRow(ring));
    const stored = (await client.query("SELECT full_name_ct, mobile_ct, mobile_bidx, email_ct FROM enquiries")).rows[0];
    for (const value of Object.values(stored)) {
      assert.ok(!String(value).includes("Synthetic Person") && !String(value).includes("9876543210"));
    }
    assert.match(String(stored.full_name_ct), /^v2\.1\./);
  });

  it("[TC-ENQ-050] refuses plaintext in any ciphertext column and malformed blind indexes", async () => {
    const { insert } = await setup();
    await refused(insert("enquiries", validEnquiryRow(ring, { full_name_ct: "Plain Name" })), "enquiries_full_name_ct_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { mobile_ct: "+919876543210" })), "enquiries_mobile_ct_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { message_ct: "free text" })), "enquiries_message_ct_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { mobile_bidx: "9876543210" })), "enquiries_mobile_bidx_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { idempotency_hash: "short" })), "enquiries_idempotency_hash_format_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { reason_ct: "plain reason" })), "appointment_requests_reason_ct_format_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { guardian_name_ct: "Plain Guardian", relationship_ct: "x" })), /guardian_name_ct_format_check/);
  });

  it("[TC-ENQ-050] enforces enumerations, public-id format, key version and email consistency", async () => {
    const { insert } = await setup();
    await refused(insert("enquiries", validEnquiryRow(ring, { status: "OPEN" })), "enquiries_status_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { age_group: "ADULT" })), "enquiries_age_group_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { nature_of_enquiry: "OTHER_THING" })), "enquiries_nature_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { public_id: "ENQ-lowercase" })), "enquiries_public_id_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { public_id: "REQ-ABCD2345" })), "enquiries_public_id_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { key_version: 0 })), "enquiries_key_version_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { preferred_contact_method: "EMAIL" })), "enquiries_email_method_check");
    const half = withEmail(ring, "enquiries", validEnquiryRow(ring));
    await refused(insert("enquiries", { ...half, email_bidx: null }), "enquiries_email_pair_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { status: "CLOSED" })), "enquiries_closed_at_check");
    await insert("enquiries", validEnquiryRow(ring, { status: "CLOSED", closed_at: "2026-11-30T10:00:00+00:00" }));
    await refused(insert("appointment_requests", validRequestRow(ring, { status: "DONE" })), "appointment_requests_status_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { counselling_type: "GROUP" })), "appointment_requests_counselling_type_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { preferred_time: null })), /preferred_time/);
    await refused(insert("appointment_requests", validRequestRow(ring, { public_id: "ENQ-ABCD2345" })), "appointment_requests_public_id_format_check");
  });

  it("[TC-ENQ-053] a duplicate public id or idempotency hash is refused (idempotency protection)", async () => {
    const { insert } = await setup();
    const first = validEnquiryRow(ring);
    await insert("enquiries", first);
    await refused(insert("enquiries", validEnquiryRow(ring, { idempotency_hash: first.idempotency_hash })), "enquiries_idempotency_hash_uidx");
    await refused(insert("enquiries", validEnquiryRow(ring, { public_id: first.public_id })), "enquiries_public_id_uidx");
    const req = validRequestRow(ring);
    await insert("appointment_requests", req);
    await refused(insert("appointment_requests", validRequestRow(ring, { idempotency_hash: req.idempotency_hash })), "appointment_requests_idempotency_hash_uidx");
    await refused(insert("appointment_requests", validRequestRow(ring, { public_id: req.public_id })), "appointment_requests_public_id_uidx");
  });

  it("[TC-ENQ-050] a request requires an age group; the other approved optional fields stay optional", async () => {
    const { insert } = await setup();
    await refused(insert("appointment_requests", validRequestRow(ring, { age_group: null })), /age_group/);
    await insert("appointment_requests", validRequestRow(ring, { preferred_date: null, preferred_contact_time: null }));
    await insert("enquiries", validEnquiryRow(ring, { age_group: null, preferred_contact_time: null }));
  });

  it("[TC-ENQ-051] confirmation invariants: CONFIRMED needs a named user and time, and only an active administrator or psychologist may confirm", async () => {
    const { w, client, insert } = await setup();
    const confirmedAt = "2026-11-30T10:00:00+00:00";
    await refused(insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED" })), /requires an active administrator or psychologist|appointment_requests_confirmation_check/);
    await refused(
      insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED", confirmed_at: confirmedAt })),
      /requires an active administrator or psychologist|appointment_requests_confirmation_(pair_)?check/,
    );
    await refused(
      insert("appointment_requests", validRequestRow(ring, { confirmed_by_user_id: w.psychologistUserId })),
      "appointment_requests_confirmation_pair_check",
    );
    // authorization at the database level
    await refused(
      insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED", confirmed_at: confirmedAt, confirmed_by_user_id: w.staff.userId })),
      "requires an active administrator or psychologist",
    );
    await refused(
      insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED", confirmed_at: confirmedAt, confirmed_by_user_id: w.patientA.userId })),
      "requires an active administrator or psychologist",
    );
    await refused(
      insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED", confirmed_at: confirmedAt, confirmed_by_user_id: randomUUID() })),
      /requires an active administrator or psychologist|foreign key/,
    );
    await insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED", confirmed_at: confirmedAt, confirmed_by_user_id: w.psychologistUserId }));
    await insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED", confirmed_at: confirmedAt, confirmed_by_user_id: w.administrator.userId }));

    // an existing unconfirmed request cannot be moved to CONFIRMED by staff or a suspended psychologist
    const pending = validRequestRow(ring);
    await insert("appointment_requests", pending);
    await refused(
      client.query("UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2 WHERE id = $3", [confirmedAt, w.staff.userId, pending.id]),
      "requires an active administrator or psychologist",
    );
    const suspended = await createPsychologistPersona(w, { key: "psychologist.suspended", role: "PSYCHOLOGIST", email: "suspended-psy@example.test", displayName: "Suspended" });
    await client.query("UPDATE users SET status = 'SUSPENDED' WHERE id = $1", [suspended.userId]);
    await refused(
      client.query("UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2 WHERE id = $3", [confirmedAt, suspended.userId, pending.id]),
      "requires an active administrator or psychologist",
    );
    await client.query("UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2 WHERE id = $3", [confirmedAt, w.psychologistUserId, pending.id]);
    const state = (await client.query("SELECT status FROM appointment_requests WHERE id = $1", [pending.id])).rows[0];
    assert.equal(state.status, "CONFIRMED");
  });

  it("[TC-ENQ-051] the CHECK constraints enforce the confirmation invariant on their own, even with the guard trigger disabled", async () => {
    const { w, client, insert } = await setup();
    await client.exec("ALTER TABLE appointment_requests DISABLE TRIGGER appointment_requests_confirmation_guard");
    await refused(insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED" })), "appointment_requests_confirmation_check");
    await refused(
      insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED", confirmed_at: "2026-11-30T10:00:00+00:00" })),
      /appointment_requests_confirmation_(pair_)?check/,
    );
    await refused(
      insert("appointment_requests", validRequestRow(ring, { confirmed_by_user_id: w.psychologistUserId })),
      "appointment_requests_confirmation_pair_check",
    );
  });

  it("[TC-ENQ-052] guardian and minor constraints: guardian name and relationship are required for under-18 age groups or a child", async () => {
    const { insert } = await setup();
    const guardian = (publicId: string) => ({
      guardian_name_ct: sealFor(ring, "appointment_requests", publicId, "guardian_name_ct", "Synthetic Guardian"),
      relationship_ct: sealFor(ring, "appointment_requests", publicId, "relationship_ct", "Parent"),
    });
    for (const over of [{ age_group: "BELOW_13" }, { age_group: "AGE_13_17" }, { enquiring_for: "CHILD" }] as Row[]) {
      await refused(insert("appointment_requests", validRequestRow(ring, over)), "appointment_requests_guardian_check");
      const base = validRequestRow(ring, over);
      await refused(
        insert("appointment_requests", { ...base, guardian_name_ct: guardian(base.public_id as string).guardian_name_ct }),
        "appointment_requests_guardian_check",
      );
      const ok = validRequestRow(ring, over);
      await insert("appointment_requests", { ...ok, ...guardian(ok.public_id as string) });
    }
    await insert("appointment_requests", validRequestRow(ring, { age_group: "AGE_18_24", enquiring_for: "SELF" }));
    await insert("appointment_requests", validRequestRow(ring, { age_group: "PREFER_NOT_TO_SAY", enquiring_for: "FAMILY" }));
  });

  it("[TC-ENQ-052] previous-counselling detail is allowed only when the answer is YES", async () => {
    const { insert } = await setup();
    const make = (answer: string | null) => {
      const base = validRequestRow(ring, { previous_counselling: answer });
      return { ...base, previous_detail_ct: sealFor(ring, "appointment_requests", base.public_id as string, "previous_detail_ct", "synthetic detail") };
    };
    await refused(insert("appointment_requests", make("NO")), "appointment_requests_previous_detail_check");
    await refused(insert("appointment_requests", make(null)), "appointment_requests_previous_detail_check");
    await insert("appointment_requests", make("YES"));
  });

  it("[TC-ENQ-053] activities have exactly one parent, are append-only and need an actor", async () => {
    const { w, client, insert } = await setup();
    const enquiry = validEnquiryRow(ring);
    const request = validRequestRow(ring);
    await insert("enquiries", enquiry);
    await insert("appointment_requests", request);
    const activity = (over: Row = {}): Row => ({
      id: randomUUID(),
      enquiry_id: enquiry.id as string,
      appointment_request_id: null,
      activity_type: "CALL_ATTEMPT",
      note_ct: null,
      from_status: null,
      to_status: null,
      actor_user_id: w.administrator.userId,
      created_at: "2026-11-30T10:00:00+00:00",
      ...over,
    });
    await insert("enquiry_activities", activity());
    await insert("enquiry_activities", activity({ enquiry_id: null, appointment_request_id: request.id as string }));
    await refused(insert("enquiry_activities", activity({ enquiry_id: null })), "enquiry_activities_one_parent_check");
    await refused(insert("enquiry_activities", activity({ appointment_request_id: request.id as string })), "enquiry_activities_one_parent_check");
    await refused(insert("enquiry_activities", activity({ activity_type: "NOTE" })), "enquiry_activities_note_required_check");
    await refused(insert("enquiry_activities", activity({ note_ct: "plain note", activity_type: "NOTE" })), "enquiry_activities_note_format_check");
    await refused(insert("enquiry_activities", activity({ activity_type: "STATUS_CHANGE" })), "enquiry_activities_status_change_check");
    await refused(insert("enquiry_activities", activity({ activity_type: "SHARED" })), "enquiry_activities_type_check");
    await refused(insert("enquiry_activities", activity({ actor_user_id: null })), /actor_user_id/);
    await refused(insert("enquiry_activities", activity({ actor_user_id: randomUUID() })), /foreign key|violates/);
    await insert(
      "enquiry_activities",
      activity({ activity_type: "NOTE", note_ct: sealFor(ring, "enquiries", enquiry.public_id as string, "note_ct", "synthetic note") }),
    );
    await refused(client.query("UPDATE enquiry_activities SET to_status = 'X'"), "append-only");
    await refused(client.query("DELETE FROM enquiry_activities"), "append-only");
    // a parent with activities cannot be deleted
    await refused(client.query("DELETE FROM enquiries WHERE id = $1", [enquiry.id]), /foreign key|violates/);
  });

  it("[TC-ENQ-050] key registry: purpose and version rules, versions are unique per purpose", async () => {
    const { insert } = await setup();
    const row = (over: Row = {}): Row => ({ key_version: 1, purpose: "DATA", created_at: "2026-11-30T09:00:00+00:00", retired_at: null, notes: null, ...over });
    await insert("data_key_registry", row());
    await insert("data_key_registry", row({ purpose: "BLIND_INDEX" }));
    await refused(insert("data_key_registry", row()), /data_key_registry_pkey|duplicate key/);
    await refused(insert("data_key_registry", row({ key_version: 2, purpose: "OTHER" })), "data_key_registry_purpose_check");
    await refused(insert("data_key_registry", row({ key_version: 0 })), "data_key_registry_version_check");
    await refused(insert("data_key_registry", row({ key_version: 3, retired_at: "2026-11-29T09:00:00+00:00" })), "data_key_registry_retired_check");
    await refused(insert("data_key_registry", row({ key_version: 4, notes: "x".repeat(501) })), "data_key_registry_notes_check");
  });

  it("[TC-ENQ-050] the new tables have no plaintext-looking personal column and no IP column; timestamps are timestamptz", async () => {
    const { client } = await setup();
    const rows = (
      await client.query(
        "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('enquiries','appointment_requests','enquiry_activities','data_key_registry')",
      )
    ).rows as { table_name: string; column_name: string; data_type: string }[];
    assert.ok(rows.length > 40);
    const personal = /(name|mobile|phone|email|message|note|reason|detail|guardian|relationship|occupation|address|ip|ip_address)/;
    for (const { table_name, column_name, data_type } of rows) {
      if (personal.test(column_name)) {
        assert.ok(/_ct$|_bidx$|_at$|_user_id$|^key_version$|^notes$|^privacy_notice_version$|^whatsapp_enabled$|^activity_type$|^preferred_contact_method$|^nature_of_enquiry$|^counselling_type$|^previous_counselling$/.test(column_name), `${table_name}.${column_name}`);
      }
      assert.ok(!/^(ip|ip_address|client_ip|remote_addr)$/.test(column_name), `${table_name}.${column_name}`);
      if (column_name.endsWith("_at")) assert.equal(data_type, "timestamp with time zone", `${table_name}.${column_name}`);
      if (column_name.endsWith("_ct") || column_name.endsWith("_bidx")) assert.equal(data_type, "text");
    }
    // notes in the key registry is bookkeeping only; verify it has the bounded length check (no key material column exists)
    assert.ok(!rows.some((r) => /key_material|secret|key_value|private/.test(r.column_name)));
  });
});

describe("[TC-ENQ-054] migration 0009 apply, reapply and rollback (PGlite)", () => {
  let world: QaWorld | undefined;
  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  const names = async (client: Client, kind: "tables" | "triggers" | "functions") => {
    const query =
      kind === "tables"
        ? "SELECT tablename AS n FROM pg_tables WHERE schemaname = 'public' ORDER BY 1"
        : kind === "triggers"
          ? "SELECT tgname AS n FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1"
          : "SELECT proname AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public' ORDER BY 1";
    return (await client.query(query)).rows.map((r) => String(r.n));
  };

  it("creates exactly four tables, is idempotent on re-run, rolls back to the prior schema and re-applies", async () => {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;
    const fresh = ["appointment_requests", "data_key_registry", "enquiries", "enquiry_activities"];
    const tables = await names(client, "tables");
    for (const table of fresh) assert.ok(tables.includes(table), table);

    await client.exec(migration("0009_enquiry_core.sql")); // idempotent re-run on the same schema
    assert.deepEqual(await names(client, "tables"), tables);

    await client.exec(migration("0009_enquiry_core.down.sql"));
    const afterDown = await names(client, "tables");
    assert.deepEqual(afterDown, tables.filter((t) => !fresh.includes(t)), "only 0009 objects are removed");
    assert.ok(!(await names(client, "triggers")).some((t) => /^enquiry_|^appointment_requests_/.test(t)));
    assert.ok(!(await names(client, "functions")).some((f) => /^enquiry_activities_immutable|^appointment_requests_confirmation_guard/.test(f)));
    for (const existing of ["users", "appointments", "appointment_history", "availability_exceptions", "audit_logs"]) {
      assert.ok(afterDown.includes(existing), `${existing} untouched by rollback`);
    }

    await client.exec(migration("0009_enquiry_core.down.sql")); // idempotent down
    await client.exec(migration("0009_enquiry_core.sql"));
    assert.deepEqual(await names(client, "tables"), tables, "re-applied schema equals the original");
  });

  it("[TC-ENQ-057] migrations 0001-0008 are unchanged (content hashes) and 0010 does not exist yet", () => {
    const expected: Record<string, string> = JSON.parse(readFileSync(join(process.cwd(), "src/lib/enquiry/migration-hashes.json"), "utf8"));
    for (const [file, hash] of Object.entries(expected)) {
      const text = readFileSync(join(process.cwd(), "drizzle", file), "utf8").replace(/\r\n/g, "\n");
      assert.equal(createHash("sha256").update(text).digest("hex"), hash, `${file} changed`);
    }
    assert.equal(Object.keys(expected).length, 16, "eight migrations and their down files");
    assert.throws(() => readFileSync(join(process.cwd(), "drizzle", "0010_enquiry_outbox_and_retention.sql")));
  });
});

describe("[TC-ENQ-056] schema verification covers migration 0009 and fails closed (PGlite)", () => {
  let world: QaWorld | undefined;
  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  async function verify(client: Client, includeEnquiry = true) {
    return verifyPracticeSchema(async (text) => (await client.query(text)).rows as Record<string, unknown>[], { includeEnquiry });
  }
  // PGlite has no btree_gist exclusion constraint, so unrelated checks fail there; only the enquiry checks are asserted.
  const ENQUIRY_CHECK = /enquir|appointment_requests|data_key_registry/;
  const failing = (report: Awaited<ReturnType<typeof verify>>) => report.checks.filter((c) => c.status === "FAIL" && ENQUIRY_CHECK.test(c.name)).map((c) => c.name);

  it("the enquiry checks pass on a freshly migrated database and are absent in the default mode", async () => {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;
    assert.deepEqual(failing(await verify(client)), []);
    assert.equal((await verify(client, false)).checks.some((c) => ENQUIRY_CHECK.test(c.name)), false);
    assert.equal((await verify(client)).checks.some((c) => c.name === "constraint:enquiries_status_check"), true);
  });

  it("fails when a table, trigger, index or constraint is missing, or a constraint is NOT VALID", async () => {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;

    await client.exec("ALTER TABLE appointment_requests DROP CONSTRAINT appointment_requests_confirmation_check");
    assert.ok(failing(await verify(client)).includes("constraint:appointment_requests_confirmation_check"));
    await client.exec("ALTER TABLE appointment_requests ADD CONSTRAINT appointment_requests_confirmation_check CHECK (status <> 'CONFIRMED' OR confirmed_by_user_id IS NOT NULL) NOT VALID");
    assert.ok(failing(await verify(client)).includes("constraint-validated:appointment_requests_confirmation_check"));
    await client.exec("ALTER TABLE appointment_requests VALIDATE CONSTRAINT appointment_requests_confirmation_check");
    assert.deepEqual(failing(await verify(client)), []);

    await client.exec("DROP TRIGGER appointment_requests_confirmation_guard ON appointment_requests");
    assert.ok(failing(await verify(client)).includes("trigger:appointment_requests_confirmation_guard"));
    await client.exec("DROP INDEX enquiries_idempotency_hash_uidx");
    assert.ok(failing(await verify(client)).includes("index:enquiries_idempotency_hash_uidx"));
    await client.exec(migration("0009_enquiry_core.down.sql"));
    assert.ok(failing(await verify(client)).includes("table:enquiries"));
    assert.deepEqual(failing(await verify(client, false)), [], "without the enquiry option a database lacking 0009 still verifies");
  });
});
