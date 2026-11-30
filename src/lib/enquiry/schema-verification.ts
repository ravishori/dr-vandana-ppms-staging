import {
  CONSTRAINT_CATALOG_SQL,
  summarizeSchemaChecks,
  type ConstraintCatalogRow,
  type SchemaCheck,
  type SchemaQueryFn,
  type SchemaVerificationReport,
} from "@/lib/identity/schema-verification";

/**
 * Verification of migration 0009 (enquiry core). Kept apart from verifyPracticeSchema on purpose: a database that has
 * not received 0009 is a valid database for code that does not use enquiry storage. Enabled enquiry storage, however,
 * must not run without it (see runtime.ts), so this check is mandatory in that case.
 *
 * It verifies behaviour-bearing objects, not just names: every constraint exists and is validated; each trigger exists,
 * is enabled, and has the expected timing, events, level and function (and no WHEN clause); the guard functions exist
 * (the redaction function SECURITY DEFINER with a fixed search_path); PUBLIC holds no TRUNCATE privilege on the tables
 * and no EXECUTE privilege on the redaction function.
 */
export const ENQUIRY_TABLES = ["enquiries", "appointment_requests", "enquiry_activities", "data_key_registry"] as const;

export const ENQUIRY_CONSTRAINTS = [
  "data_key_registry_purpose_check",
  "data_key_registry_version_check",
  "data_key_registry_retired_check",
  "data_key_registry_notes_check",
  "enquiries_status_check",
  "enquiries_enquiring_for_check",
  "enquiries_age_group_check",
  "enquiries_contact_method_check",
  "enquiries_nature_check",
  "enquiries_contact_time_check",
  "enquiries_full_name_ct_format_check",
  "enquiries_mobile_ct_format_check",
  "enquiries_email_ct_format_check",
  "enquiries_message_ct_format_check",
  "enquiries_key_version_match_check",
  "enquiries_public_id_format_check",
  "enquiries_mobile_bidx_format_check",
  "enquiries_email_bidx_format_check",
  "enquiries_idempotency_hash_format_check",
  "enquiries_request_fingerprint_format_check",
  "enquiries_key_version_check",
  "enquiries_bidx_key_version_check",
  "enquiries_email_pair_check",
  "enquiries_email_method_check",
  "enquiries_closed_at_check",
  "enquiries_timestamps_check",
  "enquiries_privacy_version_check",
  "enquiries_required_key_version_check",
  "appointment_requests_status_check",
  "appointment_requests_enquiring_for_check",
  "appointment_requests_age_group_check",
  "appointment_requests_contact_method_check",
  "appointment_requests_contact_time_check",
  "appointment_requests_counselling_type_check",
  "appointment_requests_preferred_time_check",
  "appointment_requests_previous_check",
  "appointment_requests_referral_check",
  "appointment_requests_full_name_ct_format_check",
  "appointment_requests_mobile_ct_format_check",
  "appointment_requests_email_ct_format_check",
  "appointment_requests_guardian_name_ct_format_check",
  "appointment_requests_relationship_ct_format_check",
  "appointment_requests_occupation_education_ct_format_check",
  "appointment_requests_reason_ct_format_check",
  "appointment_requests_previous_detail_ct_format_check",
  "appointment_requests_referral_detail_ct_format_check",
  "appointment_requests_key_version_match_check",
  "appointment_requests_public_id_format_check",
  "appointment_requests_mobile_bidx_format_check",
  "appointment_requests_email_bidx_format_check",
  "appointment_requests_idempotency_hash_format_check",
  "appointment_requests_request_fingerprint_format_check",
  "appointment_requests_key_version_check",
  "appointment_requests_bidx_key_version_check",
  "appointment_requests_email_pair_check",
  "appointment_requests_email_method_check",
  "appointment_requests_closed_at_check",
  "appointment_requests_timestamps_check",
  "appointment_requests_privacy_version_check",
  "appointment_requests_required_key_version_check",
  "appointment_requests_confirmation_check",
  "appointment_requests_confirmation_pair_check",
  "appointment_requests_pre_confirmation_check",
  "appointment_requests_confirmed_after_created_check",
  "appointment_requests_guardian_check",
  "appointment_requests_previous_detail_check",
  "enquiry_activities_one_parent_check",
  "enquiry_activities_type_check",
  "enquiry_activities_note_format_check",
  "enquiry_activities_note_required_check",
  "enquiry_activities_redacted_check",
  "enquiry_activities_key_version_check",
  "enquiry_activities_key_version_match_check",
  "enquiry_activities_status_change_check",
  "enquiry_activities_status_label_check",
] as const;

export const ENQUIRY_INDEXES = [
  "enquiries_public_id_uidx",
  "enquiries_idempotency_hash_uidx",
  "appointment_requests_public_id_uidx",
  "appointment_requests_idempotency_hash_uidx",
] as const;

type TriggerSpec = { name: string; table: string; events: string[]; level: "row" | "statement"; fn: string };

export const ENQUIRY_TRIGGERS: readonly TriggerSpec[] = [
  { name: "enquiries_guard", table: "enquiries", events: ["insert", "update"], level: "row", fn: "enquiry_record_guard" },
  { name: "appointment_requests_guard", table: "appointment_requests", events: ["insert", "update"], level: "row", fn: "enquiry_record_guard" },
  { name: "appointment_requests_confirmation_guard", table: "appointment_requests", events: ["insert", "update"], level: "row", fn: "appointment_requests_confirmation_guard" },
  { name: "enquiry_activities_actor_guard", table: "enquiry_activities", events: ["insert"], level: "row", fn: "enquiry_activities_actor_guard" },
  { name: "enquiry_activities_no_update", table: "enquiry_activities", events: ["update", "delete"], level: "row", fn: "enquiry_activities_immutable" },
  { name: "enquiry_activities_no_truncate", table: "enquiry_activities", events: ["truncate"], level: "statement", fn: "enquiry_forbid_truncate" },
  { name: "enquiries_no_truncate", table: "enquiries", events: ["truncate"], level: "statement", fn: "enquiry_forbid_truncate" },
  { name: "appointment_requests_no_truncate", table: "appointment_requests", events: ["truncate"], level: "statement", fn: "enquiry_forbid_truncate" },
];

export const ENQUIRY_FUNCTIONS = [
  { name: "enquiry_require_user", securityDefiner: false },
  { name: "enquiry_transition_allowed", securityDefiner: false },
  { name: "enquiry_record_guard", securityDefiner: false },
  { name: "appointment_requests_confirmation_guard", securityDefiner: false },
  { name: "enquiry_activities_actor_guard", securityDefiner: false },
  { name: "enquiry_activities_immutable", securityDefiner: false },
  { name: "enquiry_forbid_truncate", securityDefiner: false },
  { name: "enquiry_activity_redact_note", securityDefiner: true },
] as const;

const TRIGGER_CATALOG_SQL =
  "SELECT t.tgname AS name, t.tgenabled::text AS enabled, c.relname AS relname, pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal";
const FUNCTION_CATALOG_SQL =
  "SELECT p.proname AS name, p.prosecdef AS secdef, coalesce(p.proconfig::text, '') AS config FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'";
const TRUNCATE_PRIVILEGE_SQL =
  "SELECT c.relname AS name, has_table_privilege('public', c.oid, 'TRUNCATE') AS allowed FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ('enquiries', 'appointment_requests', 'enquiry_activities', 'data_key_registry')";
const REDACT_PRIVILEGE_SQL =
  "SELECT has_function_privilege('public', 'enquiry_activity_redact_note(uuid, uuid)', 'EXECUTE') AS allowed";

const TRIGGER_DEF = /^create trigger (\S+) (before|after|instead of) (.+?) on (\S+) for each (row|statement) execute (?:function|procedure) ([a-z_.]+)\(\)$/;

export function evaluateTriggerDefinition(spec: TriggerSpec, row: { enabled?: unknown; definition?: unknown } | undefined): SchemaCheck[] {
  const exists = row !== undefined;
  const text = typeof row?.definition === "string" ? row.definition.toLowerCase().replace(/\s+/g, " ").trim() : "";
  const match = TRIGGER_DEF.exec(text);
  const events = match ? match[3].split(" or ").map((event) => event.trim()).sort() : [];
  const definitionOk =
    match !== null &&
    match[1] === spec.name &&
    match[2] === "before" &&
    events.join(",") === [...spec.events].sort().join(",") &&
    match[4].replace(/^public\./, "") === spec.table &&
    match[5] === spec.level &&
    match[6].replace(/^public\./, "") === spec.fn;
  return [
    { name: `trigger:${spec.name}`, status: exists ? "PASS" : "FAIL" },
    { name: `trigger-enabled:${spec.name}`, status: row?.enabled === "O" ? "PASS" : "FAIL" },
    { name: `trigger-definition:${spec.name}`, status: definitionOk ? "PASS" : "FAIL" },
  ];
}

function validated(rows: ConstraintCatalogRow[]): SchemaCheck[] {
  return ENQUIRY_CONSTRAINTS.flatMap((name): SchemaCheck[] => {
    const row = rows.find((candidate) => candidate.name === name);
    const ok =
      row !== undefined &&
      row.contype === "c" &&
      typeof row.definition === "string" &&
      row.definition.length > 0 &&
      !/(^|[^a-z])not valid($|[^a-z])/i.test(row.definition);
    return [
      { name: `constraint:${name}`, status: row ? "PASS" : "FAIL" },
      { name: `constraint-validated:${name}`, status: ok ? "PASS" : "FAIL" },
    ];
  });
}

async function safe(query: SchemaQueryFn, sql: string): Promise<Record<string, unknown>[] | null> {
  try {
    return await query(sql);
  } catch {
    return null;
  }
}

export async function verifyEnquirySchema(query: SchemaQueryFn): Promise<SchemaVerificationReport> {
  const tableRows = await query("SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'");
  const tables = new Set(tableRows.map((row) => String(row.name)));
  const constraints = (await query(CONSTRAINT_CATALOG_SQL)).map(
    (row): ConstraintCatalogRow => ({
      name: String(row.name),
      contype: typeof row.contype === "string" ? row.contype : null,
      relname: typeof row.relname === "string" ? row.relname : null,
      definition: typeof row.definition === "string" ? row.definition : null,
    }),
  );
  const indexRows = await query("SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public'");
  const indexes = new Set(indexRows.map((row) => String(row.name)));
  const triggers = await query(TRIGGER_CATALOG_SQL);
  const functions = await query(FUNCTION_CATALOG_SQL);
  const truncateRows = await safe(query, TRUNCATE_PRIVILEGE_SQL);
  const redactRows = await safe(query, REDACT_PRIVILEGE_SQL);

  const checks: SchemaCheck[] = [
    ...ENQUIRY_TABLES.map((name): SchemaCheck => ({ name: `table:${name}`, status: tables.has(name) ? "PASS" : "FAIL" })),
    ...validated(constraints),
    ...ENQUIRY_INDEXES.map((name): SchemaCheck => ({ name: `index:${name}`, status: indexes.has(name) ? "PASS" : "FAIL" })),
    ...ENQUIRY_TRIGGERS.flatMap((spec) =>
      evaluateTriggerDefinition(spec, triggers.find((row) => row.name === spec.name && row.relname === spec.table)),
    ),
    ...ENQUIRY_FUNCTIONS.flatMap((spec): SchemaCheck[] => {
      const row = functions.find((candidate) => candidate.name === spec.name);
      const config = typeof row?.config === "string" ? row.config : "";
      const ok = row !== undefined && Boolean(row.secdef) === spec.securityDefiner && (!spec.securityDefiner || /search_path=/.test(config));
      return [{ name: `function:${spec.name}`, status: ok ? "PASS" : "FAIL" }];
    }),
    {
      name: "privilege:public-has-no-truncate",
      status:
        truncateRows !== null && truncateRows.length === ENQUIRY_TABLES.length && truncateRows.every((row) => row.allowed === false)
          ? "PASS"
          : "FAIL",
    },
    {
      name: "privilege:public-cannot-execute-redaction",
      status: redactRows !== null && redactRows.length === 1 && redactRows[0].allowed === false ? "PASS" : "FAIL",
    },
  ];
  return summarizeSchemaChecks(checks);
}
