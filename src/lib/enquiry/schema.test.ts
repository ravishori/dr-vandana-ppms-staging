import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { assertBlindIndexVersionKnown, blindIndexLookup, blindIndexVersionStatus, buildRecordBlindIndexes, mobileBlindIndexes } from "@/lib/enquiry/crypto";
import { verifyEnquiryApplicationRole, verifyEnquirySchema } from "@/lib/enquiry/schema-verification";
import {
  createTestEnquiryKeyring,
  insertSql,
  sealFor,
  validActivityRow,
  validEnquiryRow,
  validRequestRow,
  withEmail,
  type Row,
} from "@/lib/enquiry/test-support";
import { PGlite } from "@electric-sql/pglite";
import { applyIdentityMigrationSql } from "@/lib/identity/db";
import { createPsychologistPersona, createQaWorld, type QaWorld } from "@/lib/testing/factories";

type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; exec: (sql: string) => Promise<unknown> };

const ring = createTestEnquiryKeyring();
const migration = (name: string) => readFileSync(join(process.cwd(), "drizzle", name), "utf8");
const T1 = "2026-11-30T10:00:00+00:00";
const T2 = "2026-11-30T11:00:00+00:00";
const AUTH = /requires an active user with an authorised role/;

describe("migration 0009 database constraints and guards (PGlite, synthetic data)", () => {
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

  async function refused(promise: Promise<unknown>, pattern: RegExp | string) {
    await assert.rejects(promise, (error: Error) => {
      const text = `${error.message} ${(error as { constraint?: string }).constraint ?? ""}`;
      return typeof pattern === "string" ? text.includes(pattern) : pattern.test(text);
    });
  }

  it("[TC-ENQ-050] accepts a valid enquiry and a valid request, and stores only ciphertext and hashes in the personal columns", async () => {
    const { client, insert } = await setup();
    await insert("enquiries", withEmail(ring, "enquiries", validEnquiryRow(ring, { preferred_contact_method: "EMAIL" })));
    await insert("appointment_requests", validRequestRow(ring));
    const stored = (await client.query("SELECT full_name_ct, mobile_ct, mobile_bidx, email_ct FROM enquiries")).rows[0];
    for (const value of Object.values(stored)) {
      assert.ok(!String(value).includes("Synthetic Person") && !String(value).includes("9876543210"));
    }
    assert.match(String(stored.full_name_ct), /^v2\.1\./);
  });

  it("[TC-ENQ-050] refuses plaintext in any ciphertext column and malformed blind indexes or fingerprints", async () => {
    const { insert } = await setup();
    await refused(insert("enquiries", validEnquiryRow(ring, { full_name_ct: "Plain Name" })), /enquiries_full_name_ct_format_check|enquiries_required_key_version_check/);
    await refused(insert("enquiries", validEnquiryRow(ring, { mobile_ct: "+919876543210" })), /enquiries_mobile_ct_format_check|enquiries_required_key_version_check/);
    await refused(insert("enquiries", validEnquiryRow(ring, { message_ct: "free text" })), /enquiries_message_ct_format_check|enquiries_key_version_match_check/);
    await refused(insert("enquiries", validEnquiryRow(ring, { mobile_bidx: "9876543210" })), "enquiries_mobile_bidx_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { idempotency_hash: "short" })), "enquiries_idempotency_hash_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { request_fingerprint: "short" })), "enquiries_request_fingerprint_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { bidx_key_version: 0 })), "enquiries_bidx_key_version_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { reason_ct: "plain reason" })), /appointment_requests_reason_ct_format_check|appointment_requests_key_version_match_check/);
    await refused(insert("appointment_requests", validRequestRow(ring, { guardian_name_ct: "Plain Guardian", relationship_ct: "x" })), /guardian_name_ct_format_check/);
  });

  it("[TC-ENQ-050] enforces enumerations, public-id format and email consistency", async () => {
    const { insert } = await setup();
    await refused(insert("enquiries", validEnquiryRow(ring, { status: "OPEN" })), "enquiries_status_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { age_group: "ADULT" })), "enquiries_age_group_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { nature_of_enquiry: "OTHER_THING" })), "enquiries_nature_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { public_id: "ENQ-lowercase" })), "enquiries_public_id_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { public_id: "REQ-ABCD2345" })), "enquiries_public_id_format_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { key_version: 0 })), /enquiries_key_version_check|key_version_match/);
    await refused(insert("enquiries", validEnquiryRow(ring, { preferred_contact_method: "EMAIL" })), "enquiries_email_method_check");
    const half = withEmail(ring, "enquiries", validEnquiryRow(ring));
    await refused(insert("enquiries", { ...half, email_bidx: null }), "enquiries_email_pair_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { status: "DONE" })), "appointment_requests_status_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { counselling_type: "GROUP" })), "appointment_requests_counselling_type_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { preferred_time: null })), /preferred_time/);
    await refused(insert("appointment_requests", validRequestRow(ring, { public_id: "ENQ-ABCD2345" })), "appointment_requests_public_id_format_check");
  });

  it("[TC-ENQ-050] a request requires an age group; the other approved optional fields stay optional", async () => {
    const { insert } = await setup();
    await refused(insert("appointment_requests", validRequestRow(ring, { age_group: null })), /age_group/);
    await insert("appointment_requests", validRequestRow(ring, { preferred_date: null, preferred_contact_time: null }));
    await insert("enquiries", validEnquiryRow(ring, { age_group: null, preferred_contact_time: null }));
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
        assert.ok(/_ct$|_bidx$|_at$|_user_id$|_version$|^notes$|^privacy_notice_version$|^whatsapp_enabled$|^activity_type$|^preferred_contact_method$|^nature_of_enquiry$|^counselling_type$|^previous_counselling$|^request_fingerprint$/.test(column_name), `${table_name}.${column_name}`);
      }
      assert.ok(!/^(ip|ip_address|client_ip|remote_addr)$/.test(column_name), `${table_name}.${column_name}`);
      if (column_name.endsWith("_at")) assert.equal(data_type, "timestamp with time zone", `${table_name}.${column_name}`);
      if (column_name.endsWith("_ct") || column_name.endsWith("_bidx")) assert.equal(data_type, "text");
    }
    assert.ok(!rows.some((r) => /key_material|secret|key_value|private/.test(r.column_name)));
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

  it("[TC-ENQ-051] confirmation invariants: CONFIRMED needs a named user and time, and only an active administrator or psychologist may confirm", async () => {
    const { w, insert } = await setup();
    const confirm = (by: string) => validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: by });
    await refused(insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED" })), AUTH);
    await refused(insert("appointment_requests", confirm(w.staff.userId)), AUTH);
    await refused(insert("appointment_requests", confirm(w.patientA.userId)), AUTH);
    await refused(insert("appointment_requests", confirm(randomUUID())), AUTH);
    await refused(insert("appointment_requests", validRequestRow(ring, { confirmed_by_user_id: w.psychologistUserId })), "appointment_requests_confirmation_pair_check");
    await insert("appointment_requests", confirm(w.psychologistUserId));
    await insert("appointment_requests", confirm(w.administrator.userId));
  });

  it("[TC-ENQ-051] the CHECK constraints enforce the confirmation invariant on their own, even with the guard triggers disabled", async () => {
    const { w, client, insert } = await setup();
    await client.exec("ALTER TABLE appointment_requests DISABLE TRIGGER appointment_requests_confirmation_guard");
    await refused(insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED" })), "appointment_requests_confirmation_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1 })), /appointment_requests_confirmation_(pair_)?check/);
    await refused(insert("appointment_requests", validRequestRow(ring, { confirmed_by_user_id: w.psychologistUserId })), "appointment_requests_confirmation_pair_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { status: "UNDER_REVIEW", confirmed_at: T1, confirmed_by_user_id: w.psychologistUserId })), "appointment_requests_pre_confirmation_check");
  });

  it("[TC-ENQ-064] the confirmation trigger checks the confirmer when a request becomes CONFIRMED or the confirmer changes, not on unrelated updates (S1-06)", async () => {
    const { w, client, insert } = await setup();
    const pending = validRequestRow(ring);
    await insert("appointment_requests", pending);
    const confirm = (by: string) =>
      client.query("UPDATE appointment_requests SET status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1, updated_at = $1 WHERE id = $3", [T1, by, pending.id]);

    // initial confirmation: STAFF refused, suspended psychologist refused, active psychologist accepted
    await refused(confirm(w.staff.userId), AUTH);
    const suspended = await createPsychologistPersona(w, { key: "psychologist.suspended", role: "PSYCHOLOGIST", email: "suspended-psy@example.test", displayName: "Suspended" });
    await client.query("UPDATE users SET status = 'SUSPENDED' WHERE id = $1", [suspended.userId]);
    await refused(confirm(suspended.userId), AUTH);
    await confirm(w.psychologistUserId);
    assert.equal((await client.query("SELECT status FROM appointment_requests WHERE id = $1", [pending.id])).rows[0].status, "CONFIRMED");

    // the original confirmer is suspended later: unrelated updates, archival and closing still work
    await client.query("UPDATE users SET status = 'SUSPENDED' WHERE id = $1", [w.psychologistUserId]);
    await client.query("UPDATE appointment_requests SET whatsapp_enabled = true, updated_at = $1 WHERE id = $2", [T2, pending.id]);
    await client.query("UPDATE appointment_requests SET archived_at = $1, updated_at = $1 WHERE id = $2", [T2, pending.id]);
    await client.query("UPDATE appointment_requests SET retention_hold = true, delete_after = NULL, updated_at = $1 WHERE id = $2", [T2, pending.id]);
    await client.query("UPDATE appointment_requests SET status = 'CLOSED', closed_at = $1, status_changed_at = $1, updated_at = $1 WHERE id = $2", [T2, pending.id]);
    assert.equal((await client.query("SELECT status FROM appointment_requests WHERE id = $1", [pending.id])).rows[0].status, "CLOSED");

    // changing the recorded confirmer of a closed request to an unauthorised user is refused too
    await refused(client.query("UPDATE appointment_requests SET confirmed_by_user_id = $1 WHERE id = $2", [w.staff.userId, pending.id]), /confirmation evidence changes only as part of a confirmation/);

    // but changing the confirmer (or the confirmation time) is authorised again
    const second = validRequestRow(ring, { status: "CONFIRMED", confirmed_at: T1, confirmed_by_user_id: w.administrator.userId });
    await insert("appointment_requests", second);
    await refused(client.query("UPDATE appointment_requests SET confirmed_by_user_id = $1 WHERE id = $2", [w.staff.userId, second.id]), AUTH);
    await refused(client.query("UPDATE appointment_requests SET confirmed_by_user_id = $1 WHERE id = $2", [w.psychologistUserId, second.id]), AUTH);
    await client.query("UPDATE appointment_requests SET confirmed_at = $1 WHERE id = $2", [T2, second.id]);
  });

  it("[TC-ENQ-065] assignees and activity actors must be active staff, administrators or psychologists (S1-07)", async () => {
    const { w, client, insert } = await setup();
    const enquiry = validEnquiryRow(ring);
    await insert("enquiries", enquiry);
    const target = { table: "enquiries" as const, id: enquiry.id as string, publicId: enquiry.public_id as string };
    const assign = (user: string) => client.query("UPDATE enquiries SET assigned_to_user_id = $1 WHERE id = $2", [user, enquiry.id]);
    await refused(assign(w.patientA.userId), AUTH);
    await refused(assign(randomUUID()), /foreign key|violates|requires an active/);
    await assign(w.staff.userId);
    await assign(w.administrator.userId);
    await assign(w.psychologistUserId);
    await refused(insert("enquiries", validEnquiryRow(ring, { assigned_to_user_id: w.patientA.userId })), AUTH);
    await refused(insert("appointment_requests", validRequestRow(ring, { assigned_to_user_id: w.patientA.userId })), AUTH);
    await insert("appointment_requests", validRequestRow(ring, { assigned_to_user_id: w.staff.userId }));

    await refused(insert("enquiry_activities", validActivityRow(ring, target, w.patientA.userId)), AUTH);
    await insert("enquiry_activities", validActivityRow(ring, target, w.staff.userId));
    await client.query("UPDATE users SET status = 'DISABLED' WHERE id = $1", [w.staff.userId]);
    await refused(insert("enquiry_activities", validActivityRow(ring, target, w.staff.userId)), AUTH);
    // an assignment that already exists does not block unrelated updates after the assignee is suspended
    await client.query("UPDATE enquiries SET assigned_to_user_id = $1 WHERE id = $2", [w.administrator.userId, enquiry.id]);
    await client.query("UPDATE users SET status = 'SUSPENDED' WHERE id = $1", [w.administrator.userId]);
    await client.query("UPDATE enquiries SET whatsapp_enabled = false, updated_at = $1 WHERE id = $2", [T2, enquiry.id]);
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
      await refused(insert("appointment_requests", { ...base, guardian_name_ct: guardian(base.public_id as string).guardian_name_ct }), "appointment_requests_guardian_check");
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

  it("[TC-ENQ-068] the row key_version must equal the key version inside every ciphertext (S1-11)", async () => {
    const { w, insert } = await setup();
    await refused(insert("enquiries", validEnquiryRow(ring, { key_version: 9 })), "enquiries_required_key_version_check");
    const mixed = withEmail(ring, "enquiries", validEnquiryRow(ring));
    await refused(insert("enquiries", { ...mixed, email_ct: String(mixed.email_ct).replace(/^v2\.1\./, "v2.2.") }), "enquiries_key_version_match_check");
    await refused(insert("appointment_requests", validRequestRow(ring, { key_version: 2 })), "appointment_requests_required_key_version_check");
    const parent = validEnquiryRow(ring);
    await insert("enquiries", parent);
    const target = { table: "enquiries" as const, id: parent.id as string, publicId: parent.public_id as string };
    const note = validActivityRow(ring, target, w.staff.userId, { activity_type: "NOTE" });
    await refused(insert("enquiry_activities", { ...note, key_version: 5 }), "enquiry_activities_key_version_match_check");
    await refused(insert("enquiry_activities", { ...note, key_version: null }), "enquiry_activities_key_version_match_check");
    await insert("enquiry_activities", note);
  });

  it("[TC-ENQ-069] status changes follow the transition rules and timestamps stay consistent (S1-12)", async () => {
    const { w, client, insert } = await setup();
    const setEnquiry = (id: unknown, sets: string, values: unknown[] = []) => client.query(`UPDATE enquiries SET ${sets} WHERE id = $${values.length + 1}`, [...values, id]);
    const enquiry = validEnquiryRow(ring);
    await insert("enquiries", enquiry);
    await setEnquiry(enquiry.id, "status = 'CONTACT_PENDING', status_changed_at = $1, updated_at = $1", [T1]);
    await setEnquiry(enquiry.id, "status = 'CONTACTED', status_changed_at = $1, updated_at = $1", [T1]);
    await refused(setEnquiry(enquiry.id, "status = 'NEW', status_changed_at = $1", [T2]), /invalid enquiry status change/);
    await refused(setEnquiry(enquiry.id, "status = 'CLOSED', status_changed_at = $1", [T2]), "enquiries_closed_at_check");
    await setEnquiry(enquiry.id, "status = 'CLOSED', closed_at = $1, status_changed_at = $1, updated_at = $1", [T2]);
    await refused(setEnquiry(enquiry.id, "status = 'CONTACTED', closed_at = NULL, status_changed_at = $1", ["2026-11-30T12:00:00+00:00"]), /invalid enquiry status change/);
    await refused(insert("enquiries", validEnquiryRow(ring, { status: "NEW", closed_at: T1 })), "enquiries_closed_at_check");

    const open = validEnquiryRow(ring);
    await insert("enquiries", open);
    await refused(setEnquiry(open.id, "status_changed_at = $1", [T2]), /status_changed_at changes only with the status/);
    await refused(setEnquiry(open.id, "updated_at = $1", ["2026-11-29T00:00:00+00:00"]), "updated_at cannot move backwards");
    await refused(setEnquiry(open.id, "status = 'CONTACTED', status_changed_at = $1", ["2026-11-29T00:00:00+00:00"]), /status_changed_at|timestamps_check/);
    await refused(setEnquiry(open.id, "public_id = 'ENQ-ZZZZ2345'"), "identifiers are immutable");
    await refused(setEnquiry(open.id, "created_at = $1", [T2]), "identifiers are immutable");
    await refused(setEnquiry(open.id, "idempotency_hash = $1", [validEnquiryRow(ring).idempotency_hash]), "identifiers are immutable");
    await refused(insert("enquiries", validEnquiryRow(ring, { updated_at: "2026-11-29T00:00:00+00:00" })), "enquiries_timestamps_check");
    await refused(insert("enquiries", validEnquiryRow(ring, { delete_after: "2026-11-29T00:00:00+00:00" })), "enquiries_timestamps_check");

    // requests: confirmed cannot return to a pre-confirmation state, terminal states stay terminal
    const req = validRequestRow(ring);
    await insert("appointment_requests", req);
    const setReq = (sets: string, values: unknown[] = []) => client.query(`UPDATE appointment_requests SET ${sets} WHERE id = $${values.length + 1}`, [...values, req.id]);
    await setReq("status = 'UNDER_REVIEW', status_changed_at = $1, updated_at = $1", [T1]);
    await setReq("status = 'AVAILABILITY_DISCUSSION', status_changed_at = $1, updated_at = $1", [T1]);
    await setReq("status = 'CONFIRMED', confirmed_at = $1, confirmed_by_user_id = $2, status_changed_at = $1, updated_at = $1", [T1, w.psychologistUserId]);
    // rescheduling and cancelling need the acting user (S2-A); the transition rules themselves are what this test exercises
    await client.exec(`SELECT set_config('ppms.actor_user_id', '${w.administrator.userId}', false)`);
    await refused(setReq("status = 'REQUEST_RECEIVED', status_changed_at = $1", [T2]), /invalid request status change/);
    await refused(setReq("status = 'UNDER_REVIEW', status_changed_at = $1", [T2]), /invalid request status change/);
    await setReq("status = 'RESCHEDULED', status_changed_at = $1, updated_at = $1", [T2]);
    // RESCHEDULED -> AVAILABILITY_DISCUSSION stays blocked (owner decision): keeping the confirmation violates a CHECK, clearing it would erase history
    await refused(setReq("status = 'AVAILABILITY_DISCUSSION', status_changed_at = $1", ["2026-11-30T11:30:00+00:00"]), /invalid request status change/);
    await refused(setReq("status = 'AVAILABILITY_DISCUSSION', status_changed_at = $1, confirmed_at = NULL, confirmed_by_user_id = NULL", ["2026-11-30T11:30:00+00:00"]), /confirmation evidence cannot be removed|invalid request status change/);
    await setReq("status = 'CANCELLED', status_changed_at = $1, updated_at = $1", [T2]);
    await refused(setReq("status = 'CONFIRMED', status_changed_at = $1", ["2026-11-30T12:00:00+00:00"]), /invalid request status change/);
    await refused(
      insert("appointment_requests", validRequestRow(ring, { status: "CANCELLED", confirmed_at: "2026-11-29T00:00:00+00:00", confirmed_by_user_id: w.administrator.userId })),
      /confirmed_after_created|timestamps_check/,
    );
  });

  it("[TC-ENQ-053] activities have exactly one parent; parents with activities cannot be deleted", async () => {
    const { w, client, insert } = await setup();
    const enquiry = validEnquiryRow(ring);
    const request = validRequestRow(ring);
    await insert("enquiries", enquiry);
    await insert("appointment_requests", request);
    const forEnquiry = { table: "enquiries" as const, id: enquiry.id as string, publicId: enquiry.public_id as string };
    const forRequest = { table: "appointment_requests" as const, id: request.id as string, publicId: request.public_id as string };
    await insert("enquiry_activities", validActivityRow(ring, forEnquiry, w.administrator.userId));
    await insert("enquiry_activities", validActivityRow(ring, forRequest, w.administrator.userId));
    const base = validActivityRow(ring, forEnquiry, w.administrator.userId);
    await refused(insert("enquiry_activities", { ...base, id: randomUUID(), enquiry_id: null }), "enquiry_activities_one_parent_check");
    await refused(insert("enquiry_activities", { ...base, id: randomUUID(), appointment_request_id: request.id as string }), "enquiry_activities_one_parent_check");
    await refused(insert("enquiry_activities", validActivityRow(ring, forEnquiry, w.administrator.userId, { activity_type: "NOTE", note_ct: null })), "enquiry_activities_note_required_check");
    await refused(insert("enquiry_activities", validActivityRow(ring, forEnquiry, w.administrator.userId, { activity_type: "NOTE", note_ct: "plain note" })), /enquiry_activities_note_format_check|enquiry_activities_key_version_match_check/);
    await refused(insert("enquiry_activities", validActivityRow(ring, forEnquiry, w.administrator.userId, { activity_type: "STATUS_CHANGE" })), "enquiry_activities_status_change_check");
    await refused(insert("enquiry_activities", validActivityRow(ring, forEnquiry, w.administrator.userId, { activity_type: "SHARED" })), "enquiry_activities_type_check");
    await refused(insert("enquiry_activities", validActivityRow(ring, forEnquiry, w.administrator.userId, { actor_user_id: null })), /actor_user_id|authorised role/);
    await refused(insert("enquiry_activities", validActivityRow(ring, forEnquiry, w.administrator.userId, { redacted_at: T1 })), /redacted/);
    await insert("enquiry_activities", validActivityRow(ring, forEnquiry, w.administrator.userId, { activity_type: "NOTE" }));
    await refused(client.query("DELETE FROM enquiries WHERE id = $1", [enquiry.id]), /foreign key|violates/);
  });

  it("[TC-ENQ-062] UPDATE, DELETE and TRUNCATE of activities are refused; TRUNCATE of the parents is refused too (S1-05)", async () => {
    const { w, client, insert } = await setup();
    const enquiry = validEnquiryRow(ring);
    await insert("enquiries", enquiry);
    const target = { table: "enquiries" as const, id: enquiry.id as string, publicId: enquiry.public_id as string };
    await insert("enquiry_activities", validActivityRow(ring, target, w.administrator.userId, { activity_type: "NOTE" }));
    await refused(client.query("UPDATE enquiry_activities SET to_status = 'X'"), "append-only");
    await refused(client.query("UPDATE enquiry_activities SET actor_user_id = $1", [w.staff.userId]), "append-only");
    await refused(client.query("DELETE FROM enquiry_activities"), "append-only");
    await refused(client.exec("TRUNCATE enquiry_activities"), "cannot be truncated");
    await refused(client.exec("TRUNCATE enquiries CASCADE"), "cannot be truncated");
    await refused(client.exec("TRUNCATE appointment_requests CASCADE"), "cannot be truncated");
    assert.equal(Number((await client.query("SELECT count(*)::int AS n FROM enquiry_activities")).rows[0].n), 1);
    assert.equal(Number((await client.query("SELECT count(*)::int AS n FROM enquiries")).rows[0].n), 1);
  });

  it("[TC-ENQ-076] a session cannot redact by claiming an administrator's identity: the session variable proves nothing (S1-05)", async () => {
    const { w, client, insert } = await setup();
    const enquiry = validEnquiryRow(ring);
    await insert("enquiries", enquiry);
    const target = { table: "enquiries" as const, id: enquiry.id as string, publicId: enquiry.public_id as string };
    const note = validActivityRow(ring, target, w.staff.userId, { activity_type: "NOTE" });
    await insert("enquiry_activities", note);

    // the earlier design accepted this: name an active administrator in the session setting, then UPDATE
    await client.exec(`SELECT set_config('ppms.enquiry_redaction_actor', '${w.administrator.userId}', false)`);
    await refused(client.query("UPDATE enquiry_activities SET note_ct = NULL, key_version = NULL, redacted_at = now() WHERE id = $1", [note.id]), "append-only");
    await refused(client.query("UPDATE enquiry_activities SET to_status = 'X' WHERE id = $1", [note.id]), "append-only");
    await refused(client.query("DELETE FROM enquiry_activities WHERE id = $1", [note.id]), "append-only");
    await client.exec("SELECT set_config('ppms.enquiry_redaction_actor', '', false)");

    // even calling the function is refused when the login session IS the table owner (this connection): the branch needs a
    // distinct, authorised login role (exercised on real PostgreSQL in schema.pg.test.ts)
    await refused(client.query("SELECT enquiry_activity_redact_note($1::uuid, $2::uuid)", [note.id, w.administrator.userId]), "append-only");
    const kept = (await client.query("SELECT note_ct FROM enquiry_activities WHERE id = $1", [note.id])).rows[0];
    assert.ok(kept.note_ct, "the note is untouched");
    assert.equal(Number((await client.query("SELECT count(*)::int n FROM audit_logs WHERE action = 'ENQUIRY_ACTIVITY_NOTE_REDACTED'")).rows[0].n), 0, "no redaction audit row was forged");
    const privilege = (await client.query("SELECT has_function_privilege('public', 'enquiry_activity_redact_note(uuid, uuid)', 'EXECUTE') AS ok")).rows[0];
    assert.equal(privilege.ok, false);
  });

  it("[TC-ENQ-066] bidx_key_version has no default and cannot be relabelled without re-generated indexes (S1-08)", async () => {
    const { client, insert } = await setup();
    const omitted = validEnquiryRow(ring);
    delete (omitted as Record<string, unknown>).bidx_key_version;
    await refused(insert("enquiries", omitted), /bidx_key_version|not-null|null value/);
    const req = validRequestRow(ring);
    delete (req as Record<string, unknown>).bidx_key_version;
    await refused(insert("appointment_requests", req), /bidx_key_version|not-null|null value/);

    const row = validEnquiryRow(ring);
    await insert("enquiries", row);
    // relabelling to version 2 while keeping the same indexes would make lookups under key 2 silently miss the row
    await refused(client.query("UPDATE enquiries SET bidx_key_version = 2 WHERE id = $1", [row.id]), /re-generated blind indexes/);
    await refused(client.query("UPDATE enquiries SET bidx_key_version = 2, email_ct = NULL WHERE id = $1", [row.id]), /re-generated blind indexes/);
    const other = createTestEnquiryKeyring();
    const regenerated = validEnquiryRow(other);
    await client.query("UPDATE enquiries SET bidx_key_version = 2, mobile_bidx = $1 WHERE id = $2", [regenerated.mobile_bidx, row.id]);
    assert.equal(Number((await client.query("SELECT bidx_key_version v FROM enquiries WHERE id = $1", [row.id])).rows[0].v), 2);
    // the same rule on requests, and an email index must change too when one exists
    const request = validRequestRow(ring, {});
    await insert("appointment_requests", withEmail(ring, "appointment_requests", request));
    await refused(client.query("UPDATE appointment_requests SET bidx_key_version = 2, mobile_bidx = $1 WHERE id = $2", [regenerated.mobile_bidx, request.id]), /re-generated blind indexes/);
  });

});

describe("migration 0009 apply, reapply and rollback (PGlite)", () => {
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

  it("[TC-ENQ-054] creates the enquiry tables (0009), the audit and history objects (0010) and the hardening (0011), is idempotent, rolls back in order to the prior schema and re-applies", async () => {
    const db = new PGlite(); // bare database: no seeded audit rows, so the guarded 0010 down file may run
    try {
      await applyIdentityMigrationSql((sql) => db.exec(sql));
      const client = db as unknown as Client;
      const columnsOfAudit = async () => (await client.query("SELECT column_name AS n FROM information_schema.columns WHERE table_name = 'audit_logs' ORDER BY 1")).rows.map((r) => String(r.n));
      const freshTables = ["appointment_requests", "appointment_request_confirmations", "data_key_registry", "enquiries", "enquiry_activities"];
      const tables = await names(client, "tables");
      const triggers = await names(client, "triggers");
      const functions = await names(client, "functions");
      const auditColumns = await columnsOfAudit();
      for (const table of freshTables) assert.ok(tables.includes(table), table);

      await client.exec(migration("0009_enquiry_core.sql")); // idempotent re-runs on the same schema
      await client.exec(migration("0010_audit_integrity_confirmation_history.sql"));
      await client.exec(migration("0011_s2a_audit_metadata_identity_hardening.sql"));
      await client.exec(migration("0012_s2a_history_insert_guard_owner.sql"));
      assert.deepEqual(await names(client, "tables"), tables);
      assert.deepEqual(await names(client, "triggers"), triggers);
      assert.deepEqual(await names(client, "functions"), functions);
      assert.deepEqual(await columnsOfAudit(), auditColumns);

      // 0011 comes off first (functions only), then 0010
      await client.exec(migration("0012_s2a_history_insert_guard_owner.down.sql"));
      await client.exec(migration("0011_s2a_audit_metadata_identity_hardening.down.sql"));
      await client.exec(migration("0012_s2a_history_insert_guard_owner.down.sql")); // idempotent down
      await client.exec(migration("0011_s2a_audit_metadata_identity_hardening.down.sql")); // idempotent down
      assert.deepEqual(await names(client, "functions"), functions, "0011 down restores the 0010 function set");
      await client.exec(migration("0011_s2a_audit_metadata_identity_hardening.sql"));
      await client.exec(migration("0012_s2a_history_insert_guard_owner.sql"));
      await client.exec(migration("0010_audit_integrity_confirmation_history.down.sql"));
      assert.deepEqual(await names(client, "tables"), tables.filter((t) => t !== "appointment_request_confirmations"));
      assert.ok(!(await names(client, "triggers")).some((t) => /^audit_logs_|^appointment_request_confirmations_|confirmation_evidence_guard|confirmation_history/.test(t)));
      assert.ok(!(await names(client, "functions")).some((f) => /^audit_|^appointment_request_confirmations_|evidence_guard|confirmation_history/.test(f)));
      assert.ok(!(await columnsOfAudit()).some((c) => ["actor_identity_source", "actor_db_role", "correlation_id"].includes(c)));
      await client.exec(migration("0010_audit_integrity_confirmation_history.down.sql")); // idempotent down

      await client.exec(migration("0009_enquiry_core.down.sql"));
      const afterDown = await names(client, "tables");
      assert.deepEqual(afterDown, tables.filter((t) => !freshTables.includes(t)), "only 0009 and 0010 objects are removed");
      assert.ok(!(await names(client, "triggers")).some((t) => /^enquir|^appointment_requests_/.test(t)));
      assert.ok(!(await names(client, "functions")).some((f) => /^enquiry_|^appointment_requests_confirmation_guard/.test(f)));
      for (const existing of ["users", "appointments", "appointment_history", "availability_exceptions", "audit_logs"]) {
        assert.ok(afterDown.includes(existing), `${existing} untouched by rollback`);
      }
      assert.ok((await names(client, "triggers")).includes("appointment_history_no_update"), "existing trigger untouched");
      await client.exec(migration("0009_enquiry_core.down.sql")); // idempotent down

      await client.exec(migration("0009_enquiry_core.sql"));
      await client.exec(migration("0010_audit_integrity_confirmation_history.sql"));
      await client.exec(migration("0011_s2a_audit_metadata_identity_hardening.sql"));
      await client.exec(migration("0012_s2a_history_insert_guard_owner.sql"));
      assert.deepEqual(await names(client, "tables"), tables, "re-applied schema equals the original");
      assert.deepEqual(await names(client, "triggers"), triggers);
      assert.deepEqual(await names(client, "functions"), functions);
      assert.deepEqual(await columnsOfAudit(), auditColumns);
    } finally {
      await db.close();
    }
  });

  it("[TC-ENQ-057] migrations 0001-0008 are unchanged and 0009 is pinned (content hashes); 0010 and 0011 are pinned", () => {
    const expected: Record<string, string> = JSON.parse(readFileSync(join(process.cwd(), "src/lib/enquiry/migration-hashes.json"), "utf8"));
    for (const [file, hash] of Object.entries(expected)) {
      const text = readFileSync(join(process.cwd(), "drizzle", file), "utf8").replace(/\r\n/g, "\n");
      assert.equal(createHash("sha256").update(text).digest("hex"), hash, `${file} changed`);
    }
    assert.equal(Object.keys(expected).length, 24, "twelve migrations and their down files");
    assert.ok("0009_enquiry_core.sql" in expected && "0009_enquiry_core.down.sql" in expected);
    assert.ok("0010_audit_integrity_confirmation_history.sql" in expected && "0010_audit_integrity_confirmation_history.down.sql" in expected);
    assert.ok("0011_s2a_audit_metadata_identity_hardening.sql" in expected && "0011_s2a_audit_metadata_identity_hardening.down.sql" in expected);
    assert.throws(() => readFileSync(join(process.cwd(), "drizzle", "0010_enquiry_outbox_and_retention.sql")));
  });
});

describe("schema verification of migration 0009 (PGlite)", () => {
  let world: QaWorld | undefined;
  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  const verify = (client: Client) => verifyEnquirySchema(async (text) => (await client.query(text)).rows as Record<string, unknown>[]);
  const failing = (report: Awaited<ReturnType<typeof verify>>) => report.checks.filter((c) => c.status === "FAIL").map((c) => c.name);

  it("[TC-ENQ-056] passes on a freshly migrated database", async () => {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;
    assert.deepEqual(failing(await verify(client)), []);
  });

  it("[TC-ENQ-056] fails closed on a missing table, index or NOT VALID constraint, and passes again once restored", async () => {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;
    await client.exec("ALTER TABLE appointment_requests DROP CONSTRAINT appointment_requests_confirmation_check");
    assert.ok(failing(await verify(client)).includes("constraint:appointment_requests_confirmation_check"));
    await client.exec("ALTER TABLE appointment_requests ADD CONSTRAINT appointment_requests_confirmation_check CHECK (status <> 'CONFIRMED' OR confirmed_by_user_id IS NOT NULL) NOT VALID");
    assert.ok(failing(await verify(client)).includes("constraint-validated:appointment_requests_confirmation_check"));
    await client.exec("ALTER TABLE appointment_requests VALIDATE CONSTRAINT appointment_requests_confirmation_check");
    assert.deepEqual(failing(await verify(client)), []);
    await client.exec("DROP INDEX enquiries_idempotency_hash_uidx");
    assert.ok(failing(await verify(client)).includes("index:enquiries_idempotency_hash_uidx"));
    await client.exec("ALTER TABLE enquiries RENAME TO enquiries_missing");
    assert.ok(failing(await verify(client)).includes("table:enquiries"));
  });

  it("[TC-ENQ-072] verifies trigger definitions, enabled state, functions and privileges, not only names (S1-18)", async () => {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;

    // disabled trigger
    await client.exec("ALTER TABLE enquiry_activities DISABLE TRIGGER enquiry_activities_no_update");
    assert.deepEqual(failing(await verify(client)), ["trigger-enabled:enquiry_activities_no_update"]);
    await client.exec("ALTER TABLE enquiry_activities ENABLE TRIGGER enquiry_activities_no_update");
    assert.deepEqual(failing(await verify(client)), []);

    // trigger present under the right name but with a weaker definition
    const replace = async (create: string) => {
      await client.exec("DROP TRIGGER enquiry_activities_no_update ON enquiry_activities");
      await client.exec(create);
    };
    await replace("CREATE TRIGGER enquiry_activities_no_update BEFORE UPDATE ON enquiry_activities FOR EACH ROW EXECUTE FUNCTION enquiry_activities_immutable()");
    assert.deepEqual(failing(await verify(client)), ["trigger-definition:enquiry_activities_no_update"]);
    await replace("CREATE TRIGGER enquiry_activities_no_update AFTER UPDATE OR DELETE ON enquiry_activities FOR EACH ROW EXECUTE FUNCTION enquiry_activities_immutable()");
    assert.deepEqual(failing(await verify(client)), ["trigger-definition:enquiry_activities_no_update"]);
    await replace("CREATE TRIGGER enquiry_activities_no_update BEFORE UPDATE OR DELETE ON enquiry_activities FOR EACH ROW WHEN (false) EXECUTE FUNCTION enquiry_activities_immutable()");
    assert.deepEqual(failing(await verify(client)), ["trigger-definition:enquiry_activities_no_update"]);
    await replace("CREATE TRIGGER enquiry_activities_no_update BEFORE UPDATE OR DELETE ON enquiry_activities FOR EACH ROW EXECUTE FUNCTION enquiry_forbid_truncate()");
    assert.deepEqual(failing(await verify(client)), ["trigger-definition:enquiry_activities_no_update"]);
    await replace("CREATE TRIGGER enquiry_activities_no_update BEFORE UPDATE OR DELETE ON enquiry_activities FOR EACH ROW EXECUTE FUNCTION enquiry_activities_immutable()");
    assert.deepEqual(failing(await verify(client)), []);

    // missing truncate guard
    await client.exec("DROP TRIGGER enquiry_activities_no_truncate ON enquiry_activities");
    assert.ok(failing(await verify(client)).includes("trigger:enquiry_activities_no_truncate"));
    await client.exec("CREATE TRIGGER enquiry_activities_no_truncate BEFORE TRUNCATE ON enquiry_activities FOR EACH STATEMENT EXECUTE FUNCTION enquiry_forbid_truncate()");
    assert.deepEqual(failing(await verify(client)), []);

    // privileges
    await client.exec("GRANT TRUNCATE ON enquiry_activities TO PUBLIC");
    assert.deepEqual(failing(await verify(client)), ["privilege:public-has-no-truncate"]);
    await client.exec("REVOKE TRUNCATE ON enquiry_activities FROM PUBLIC");
    await client.exec("GRANT EXECUTE ON FUNCTION enquiry_activity_redact_note(uuid, uuid) TO PUBLIC");
    assert.deepEqual(failing(await verify(client)), ["privilege:public-cannot-execute-redaction"]);
    await client.exec("REVOKE ALL ON FUNCTION enquiry_activity_redact_note(uuid, uuid) FROM PUBLIC");
    assert.deepEqual(failing(await verify(client)), []);

    // function properties: redaction must stay SECURITY DEFINER with a fixed search_path
    await client.exec("ALTER FUNCTION enquiry_activity_redact_note(uuid, uuid) SECURITY INVOKER");
    assert.deepEqual(failing(await verify(client)), ["function:enquiry_activity_redact_note"]);
    await client.exec("ALTER FUNCTION enquiry_activity_redact_note(uuid, uuid) SECURITY DEFINER");
    await client.exec("ALTER FUNCTION enquiry_activity_redact_note(uuid, uuid) RESET search_path");
    assert.deepEqual(failing(await verify(client)), ["function:enquiry_activity_redact_note"]);
    await client.exec("ALTER FUNCTION enquiry_activity_redact_note(uuid, uuid) SET search_path = pg_catalog, public");
    assert.deepEqual(failing(await verify(client)), []);
  });
});

describe("duplicate detection across blind-index key versions (S1-08, PGlite)", () => {
  let world: QaWorld | undefined;
  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  it("[TC-ENQ-066] a duplicate written before and after a rotation is found under every configured version; a retired version fails safely", async () => {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;
    const insert = (row: Row) => {
      const q = insertSql("enquiries", row);
      return client.query(q.text, q.values);
    };
    const hex = () => randomBytes(32).toString("hex");
    const k1 = hex();
    const k2 = hex();
    const env = (keys: string, current: string) => ({ ENQUIRY_BLIND_INDEX_KEY: undefined, ENQUIRY_BLIND_INDEX_KEYS: keys, ENQUIRY_BLIND_INDEX_KEY_CURRENT: current });
    const beforeRotation = createTestEnquiryKeyring(env(`1:${k1}`, "1"));
    const duringRotation = createTestEnquiryKeyring(env(`1:${k1},2:${k2}`, "2"));
    const afterRetirement = createTestEnquiryKeyring(env(`2:${k2}`, "2"));
    const parts = { nature: "STRESS_MANAGEMENT" };
    const rowFor = (indexes: NonNullable<ReturnType<typeof buildRecordBlindIndexes>>, over: Row = {}) =>
      validEnquiryRow(ring, { mobile_bidx: indexes.mobileBidx, bidx_key_version: indexes.bidxKeyVersion, request_fingerprint: indexes.requestFingerprint, ...over });

    const oldIndexes = buildRecordBlindIndexes(beforeRotation, { mobile: "9876543210", fingerprintParts: parts });
    const newIndexes = buildRecordBlindIndexes(duringRotation, { mobile: "+91 98765 43210", fingerprintParts: parts });
    assert.ok(oldIndexes && newIndexes);
    assert.equal(oldIndexes.bidxKeyVersion, 1);
    assert.equal(newIndexes.bidxKeyVersion, 2);
    const oldRow = rowFor(oldIndexes);
    const newRow = rowFor(newIndexes);
    await insert(oldRow);
    await insert(newRow);

    const find = async (candidate: typeof ring) => {
      const lookup = blindIndexLookup("mobile_bidx", mobileBlindIndexes(candidate, "09876543210"));
      return (await client.query(`SELECT id FROM enquiries WHERE ${lookup.sql}`, lookup.values)).rows.map((r) => r.id as string).sort();
    };
    // during the transition both rows are found (the same person, formatted differently, under two key versions)
    assert.deepEqual(await find(duringRotation), [oldRow.id as string, newRow.id as string].sort());
    // before the rotation only the old row existed under the only key; a lookup with only the new key sees only the new row
    assert.deepEqual(await find(beforeRotation), [oldRow.id as string]);
    // after the old key is retired the old row can no longer be matched (re-indexing is outstanding work), and that is detectable
    assert.deepEqual(await find(afterRetirement), [newRow.id as string]);
    const versions = (await client.query("SELECT DISTINCT bidx_key_version v FROM enquiries ORDER BY 1")).rows.map((r) => Number(r.v));
    assert.deepEqual(versions, [1, 2]);
    assert.deepEqual(versions.filter((v) => blindIndexVersionStatus(afterRetirement, v) === "UNKNOWN"), [1], "rows that can no longer be matched are identifiable");
    assert.throws(() => assertBlindIndexVersionKnown(afterRetirement, 1), (error: Error) => (error as { code?: string }).code === "unknown_key_version");
    // a row cannot be moved to the new version by relabelling alone; only together with re-generated indexes
    await refusedUpdate(client, "UPDATE enquiries SET bidx_key_version = 2 WHERE id = $1", [oldRow.id], /re-generated blind indexes/);
    await client.query("UPDATE enquiries SET bidx_key_version = 2, mobile_bidx = $1 WHERE id = $2", [newIndexes.mobileBidx, oldRow.id]);
    assert.deepEqual(await find(afterRetirement), [oldRow.id as string, newRow.id as string].sort(), "after re-indexing both rows match under the current key alone");
  });
});

async function refusedUpdate(client: Client, text: string, values: unknown[], pattern: RegExp) {
  await assert.rejects(client.query(text, values), (error: Error) => pattern.test(error.message));
}

describe("legacy-schema detection and application-role verification (S1-13, S1-18, PGlite)", () => {
  let world: QaWorld | undefined;
  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  const run = (client: Client) => async (text: string) => (await client.query(text)).rows as Record<string, unknown>[];
  const failing = (report: { checks: { name: string; status: string }[] }) => report.checks.filter((c) => c.status === "FAIL").map((c) => c.name);

  it("[TC-ENQ-077] a database shaped like the earlier Stage 1 version of 0009 is detected by the read-only verification", async () => {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;
    assert.deepEqual(failing(await verifyEnquirySchema(run(client))), []);
    // earlier version: bidx_key_version had DEFAULT 1
    await client.exec("ALTER TABLE enquiries ALTER COLUMN bidx_key_version SET DEFAULT 1");
    assert.deepEqual(failing(await verifyEnquirySchema(run(client))), ["column-no-default:enquiries.bidx_key_version"]);
    await client.exec("ALTER TABLE enquiries ALTER COLUMN bidx_key_version DROP DEFAULT");
    // earlier version: no request fingerprint column at all
    await client.exec("ALTER TABLE appointment_requests DROP COLUMN request_fingerprint");
    const missing = failing(await verifyEnquirySchema(run(client)));
    assert.ok(missing.includes("column:appointment_requests.request_fingerprint"));
    assert.ok(missing.includes("constraint:appointment_requests_request_fingerprint_format_check"));
    // earlier version: no redacted_at column and a different append-only function; the corrected checks flag the columns
    await client.exec("ALTER TABLE enquiry_activities DROP COLUMN redacted_at");
    assert.ok(failing(await verifyEnquirySchema(run(client))).includes("column:enquiry_activities.redacted_at"));
  });

  it("[TC-ENQ-077] the verification is read-only: every statement it sends is a SELECT", async () => {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;
    const sent: string[] = [];
    await verifyEnquirySchema(async (text) => {
      sent.push(text);
      return run(client)(text);
    });
    await verifyEnquiryApplicationRole(async (text) => {
      sent.push(text);
      return run(client)(text);
    }, "postgres");
    assert.ok(sent.length > 10);
    assert.ok(sent.every((text) => /^\s*SELECT\b/i.test(text)), "only SELECT statements are issued");
    assert.ok(sent.every((text) => !/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE)\b\s+(INTO|TABLE|FROM|ROLE|FUNCTION|TRIGGER|INDEX|SCHEMA|ON)\b/i.test(text)));
    const script = readFileSync("scripts/verify-enquiry-schema.ts", "utf8");
    assert.match(script, /default_transaction_read_only: true/);
    assert.ok(!/migrate|applyIdentityMigrationSql|\.down\.sql|DROP |TRUNCATE /.test(script.replace(/\/\*[\s\S]*?\*\//g, "")));
  });

  it("[TC-ENQ-078] the application-role check refuses a superuser or owner, a missing role and an unsafe role name (PGlite has only the owner)", async () => {
    world = await createQaWorld();
    const client = (world.ctx.db as unknown as { $client: Client }).$client;
    const owner = await verifyEnquiryApplicationRole(run(client), "postgres");
    assert.equal(owner.status, "FAIL");
    for (const name of ["role:not-superuser", "role:not-owner-of-enquiry-objects", "role:cannot-execute-redaction"]) {
      assert.ok(failing(owner).includes(name) || name === "role:cannot-execute-redaction", name);
    }
    assert.ok(failing(await verifyEnquiryApplicationRole(run(client), "no_such_role")).includes("role:exists"));
    for (const bad of ["x'; DROP TABLE users; --", "Postgres", "role with space", "", "a".repeat(64)]) {
      const report = await verifyEnquiryApplicationRole(run(client), bad);
      assert.deepEqual(failing(report), ["role:name-is-a-plain-lowercase-identifier"], JSON.stringify(bad));
    }
  });
});
