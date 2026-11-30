import { randomBytes, randomUUID } from "node:crypto";

import { loadEnquiryKeyring, type EnquiryKeyring } from "@/lib/enquiry/config";
import { emailBlindIndex, encryptField, hashIdempotencyKey, mobileBlindIndex } from "@/lib/enquiry/crypto";
import { generatePublicId } from "@/lib/identity/crypto";

/** Test-only helpers: synthetic keys generated per call, synthetic people, no real data. Not imported by application code. */
export function createTestEnquiryKeyring(): Extract<EnquiryKeyring, { enabled: true }> {
  const hex = () => randomBytes(32).toString("hex");
  const ring = loadEnquiryKeyring({
    ENQUIRY_STORAGE_ENABLED: "true",
    ENQUIRY_DATA_KEYS: `1:${hex()}`,
    ENQUIRY_DATA_KEY_CURRENT: "1",
    ENQUIRY_BLIND_INDEX_KEY: hex(),
  });
  if (!ring.enabled) throw new Error("test_keyring_disabled");
  return ring;
}

export type Row = Record<string, string | number | boolean | null>;

type Table = "enquiries" | "appointment_requests";

function sealed(ring: EnquiryKeyring, table: Table, publicId: string, column: string, value: string): string {
  return encryptField(ring, { table, column, publicId }, value);
}

/** A row that satisfies every constraint; override any column to build a negative case. */
export function validEnquiryRow(ring: EnquiryKeyring, over: Row = {}): Row {
  const publicId = generatePublicId("ENQ");
  const now = "2026-11-30T09:00:00+00:00";
  const mobile = "9876543210";
  return {
    id: randomUUID(),
    public_id: publicId,
    status: "NEW",
    enquiring_for: "SELF",
    age_group: "AGE_25_44",
    whatsapp_enabled: true,
    preferred_contact_method: "WHATSAPP",
    nature_of_enquiry: "STRESS_MANAGEMENT",
    preferred_contact_time: "EVENING",
    full_name_ct: sealed(ring, "enquiries", publicId, "full_name_ct", "Synthetic Person"),
    mobile_ct: sealed(ring, "enquiries", publicId, "mobile_ct", "+919876543210"),
    mobile_bidx: mobileBlindIndex(ring, mobile) as string,
    email_ct: null,
    email_bidx: null,
    message_ct: null,
    privacy_notice_version: "draft-1",
    privacy_ack_at: now,
    key_version: 1,
    idempotency_hash: hashIdempotencyKey(randomBytes(24).toString("base64url")),
    assigned_to_user_id: null,
    created_at: now,
    updated_at: now,
    status_changed_at: now,
    closed_at: null,
    archived_at: null,
    delete_after: null,
    retention_hold: false,
    ...over,
  };
}

export function validRequestRow(ring: EnquiryKeyring, over: Row = {}): Row {
  const publicId = generatePublicId("REQ");
  const now = "2026-11-30T09:00:00+00:00";
  return {
    id: randomUUID(),
    public_id: publicId,
    status: "REQUEST_RECEIVED",
    enquiring_for: "SELF",
    age_group: "AGE_25_44",
    whatsapp_enabled: false,
    preferred_contact_method: "PHONE",
    preferred_contact_time: null,
    counselling_type: "INDIVIDUAL",
    preferred_date: "2026-12-15",
    preferred_time: "MORNING",
    full_name_ct: sealed(ring, "appointment_requests", publicId, "full_name_ct", "Synthetic Person"),
    mobile_ct: sealed(ring, "appointment_requests", publicId, "mobile_ct", "+919876543210"),
    mobile_bidx: mobileBlindIndex(ring, "9876543210") as string,
    email_ct: null,
    email_bidx: null,
    guardian_name_ct: null,
    relationship_ct: null,
    occupation_education_ct: null,
    reason_ct: null,
    previous_counselling: null,
    previous_detail_ct: null,
    referral_source: null,
    referral_detail_ct: null,
    privacy_notice_version: "draft-1",
    privacy_ack_at: now,
    key_version: 1,
    idempotency_hash: hashIdempotencyKey(randomBytes(24).toString("base64url")),
    assigned_to_user_id: null,
    created_at: now,
    updated_at: now,
    status_changed_at: now,
    closed_at: null,
    archived_at: null,
    delete_after: null,
    retention_hold: false,
    confirmed_at: null,
    confirmed_by_user_id: null,
    ...over,
  };
}

export function sealFor(ring: EnquiryKeyring, table: Table, publicId: string, column: string, value: string): string {
  return sealed(ring, table, publicId, column, value);
}

export function withEmail(ring: EnquiryKeyring, table: Table, row: Row, email = "synthetic@example.test"): Row {
  return {
    ...row,
    email_ct: sealed(ring, table, row.public_id as string, "email_ct", email),
    email_bidx: emailBlindIndex(ring, email) as string,
  };
}

/** Builds a parameterised INSERT for a row object. */
export function insertSql(table: string, row: Row): { text: string; values: (string | number | boolean | null)[] } {
  const columns = Object.keys(row);
  return {
    text: `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
    values: columns.map((column) => row[column]),
  };
}
