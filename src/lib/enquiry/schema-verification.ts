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
export const ENQUIRY_TABLES = ["enquiries", "appointment_requests", "enquiry_activities", "data_key_registry", "appointment_request_confirmations"] as const;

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
  "audit_logs_identity_source_check",
  "audit_logs_correlation_id_check",
  "audit_logs_db_role_check",
  "audit_logs_metadata_safe_check",
  "appointment_request_confirmations_event_check",
  "appointment_request_confirmations_sequence_check",
  "appointment_request_confirmations_from_status_check",
  "appointment_request_confirmations_to_status_check",
  "appointment_request_confirmations_source_check",
  "appointment_request_confirmations_db_role_check",
  "appointment_request_confirmations_confirmed_at_check",
  "appointment_request_confirmations_prior_check",
  "appointment_request_confirmations_time_snapshot_check",
  "appointment_request_confirmations_correlation_check",
] as const;

export const ENQUIRY_INDEXES = [
  "enquiries_public_id_uidx",
  "enquiries_idempotency_hash_uidx",
  "appointment_requests_public_id_uidx",
  "appointment_requests_idempotency_hash_uidx",
  "appointment_request_confirmations_request_seq_uidx",
] as const;

type TriggerSpec = { name: string; table: string; events: string[]; level: "row" | "statement"; fn: string; timing?: "before" | "after" };

export const ENQUIRY_TRIGGERS: readonly TriggerSpec[] = [
  { name: "enquiries_guard", table: "enquiries", events: ["insert", "update"], level: "row", fn: "enquiry_record_guard" },
  { name: "appointment_requests_guard", table: "appointment_requests", events: ["insert", "update"], level: "row", fn: "enquiry_record_guard" },
  { name: "appointment_requests_confirmation_guard", table: "appointment_requests", events: ["insert", "update"], level: "row", fn: "appointment_requests_confirmation_guard" },
  { name: "enquiry_activities_actor_guard", table: "enquiry_activities", events: ["insert"], level: "row", fn: "enquiry_activities_actor_guard" },
  { name: "enquiry_activities_no_update", table: "enquiry_activities", events: ["update", "delete"], level: "row", fn: "enquiry_activities_immutable" },
  { name: "enquiry_activities_no_truncate", table: "enquiry_activities", events: ["truncate"], level: "statement", fn: "enquiry_forbid_truncate" },
  { name: "enquiries_no_truncate", table: "enquiries", events: ["truncate"], level: "statement", fn: "enquiry_forbid_truncate" },
  { name: "appointment_requests_no_truncate", table: "appointment_requests", events: ["truncate"], level: "statement", fn: "enquiry_forbid_truncate" },
  // S2-A (migration 0010)
  { name: "audit_logs_integrity_insert", table: "audit_logs", events: ["insert"], level: "row", fn: "audit_logs_integrity_insert" },
  { name: "audit_logs_no_update", table: "audit_logs", events: ["update", "delete"], level: "row", fn: "audit_logs_immutable" },
  { name: "audit_logs_no_truncate", table: "audit_logs", events: ["truncate"], level: "statement", fn: "enquiry_forbid_truncate" },
  { name: "appointment_request_confirmations_insert_guard", table: "appointment_request_confirmations", events: ["insert"], level: "row", fn: "appointment_request_confirmations_insert_guard" },
  { name: "appointment_request_confirmations_no_update", table: "appointment_request_confirmations", events: ["update", "delete"], level: "row", fn: "appointment_request_confirmations_immutable" },
  { name: "appointment_request_confirmations_no_truncate", table: "appointment_request_confirmations", events: ["truncate"], level: "statement", fn: "enquiry_forbid_truncate" },
  { name: "appointment_requests_confirmation_evidence_guard", table: "appointment_requests", events: ["update"], level: "row", fn: "appointment_requests_confirmation_evidence_guard" },
  { name: "appointment_requests_confirmation_history", table: "appointment_requests", events: ["insert", "update"], level: "row", fn: "appointment_requests_confirmation_history", timing: "after" },
];

/** Functions whose search_path must be exactly pg_catalog, pg_temp ("public" is never searched; S2-A hardening, migration 0011). */
export const FIXED_SEARCH_PATH_FUNCTIONS = [
  "enquiry_require_user",
  "audit_metadata_is_safe",
  "audit_logs_integrity_insert",
  "audit_logs_immutable",
  "appointment_request_confirmations_insert_guard",
  "appointment_request_confirmations_immutable",
  "appointment_requests_confirmation_evidence_guard",
  "appointment_requests_confirmation_history",
] as const;

export const ENQUIRY_FUNCTIONS = [
  { name: "enquiry_require_user", securityDefiner: false },
  { name: "enquiry_transition_allowed", securityDefiner: false },
  { name: "enquiry_record_guard", securityDefiner: true },
  { name: "appointment_requests_confirmation_guard", securityDefiner: true },
  { name: "enquiry_activities_actor_guard", securityDefiner: true },
  { name: "enquiry_activities_immutable", securityDefiner: false },
  { name: "enquiry_forbid_truncate", securityDefiner: false },
  { name: "enquiry_activity_redact_note", securityDefiner: true },
  // S2-A (migration 0010)
  { name: "audit_metadata_is_safe", securityDefiner: false },
  { name: "audit_logs_integrity_insert", securityDefiner: false },
  { name: "audit_logs_immutable", securityDefiner: false },
  { name: "appointment_request_confirmations_insert_guard", securityDefiner: false },
  { name: "appointment_request_confirmations_immutable", securityDefiner: false },
  { name: "appointment_requests_confirmation_evidence_guard", securityDefiner: false },
  { name: "appointment_requests_confirmation_history", securityDefiner: true },
] as const;

const TRIGGER_CATALOG_SQL =
  "SELECT t.tgname AS name, t.tgenabled::text AS enabled, c.relname AS relname, pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal";
const FUNCTION_CATALOG_SQL =
  "SELECT p.proname AS name, p.prosecdef AS secdef, coalesce(p.proconfig::text, '') AS config, pg_get_userbyid(p.proowner) AS owner, p.prosrc AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'";
const TABLE_OWNER_SQL =
  "SELECT c.relname AS name, pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ('enquiries', 'appointment_requests', 'enquiry_activities', 'data_key_registry', 'appointment_request_confirmations', 'audit_logs')";
const COLUMN_CATALOG_SQL =
  "SELECT table_name AS tbl, column_name AS col, is_nullable AS nullable, column_default AS dflt FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('enquiries', 'appointment_requests', 'enquiry_activities', 'audit_logs')";

/** Columns that only the corrected 0009 has; a database with the earlier Stage 1 version fails these checks. */
export const ENQUIRY_REQUIRED_COLUMNS = [
  ["enquiries", "bidx_key_version"],
  ["enquiries", "request_fingerprint"],
  ["appointment_requests", "bidx_key_version"],
  ["appointment_requests", "request_fingerprint"],
  ["enquiry_activities", "key_version"],
  ["enquiry_activities", "redacted_at"],
  ["audit_logs", "actor_identity_source"],
  ["audit_logs", "actor_db_role"],
  ["audit_logs", "correlation_id"],
] as const;
const TRUNCATE_PRIVILEGE_SQL =
  "SELECT c.relname AS name, has_table_privilege('public', c.oid, 'TRUNCATE') AS allowed FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ('enquiries', 'appointment_requests', 'enquiry_activities', 'data_key_registry', 'appointment_request_confirmations')";
const AUDIT_PRIVILEGE_SQL =
  "SELECT has_table_privilege('public', 'audit_logs', 'UPDATE') AS audit_update, has_table_privilege('public', 'audit_logs', 'DELETE') AS audit_delete, has_table_privilege('public', 'audit_logs', 'TRUNCATE') AS audit_truncate, has_table_privilege('public', 'appointment_request_confirmations', 'SELECT') AS history_select, has_table_privilege('public', 'appointment_request_confirmations', 'INSERT') AS history_insert, has_table_privilege('public', 'appointment_request_confirmations', 'UPDATE') AS history_update, has_table_privilege('public', 'appointment_request_confirmations', 'DELETE') AS history_delete";
const REDACT_PRIVILEGE_SQL =
  "SELECT has_function_privilege('public', 'enquiry_activity_redact_note(uuid, uuid)', 'EXECUTE') AS allowed";
const METADATA_PROBE_SQL =
  `SELECT public.audit_metadata_is_safe('{"password":"x"}'::jsonb) AS top,
          public.audit_metadata_is_safe('{"a":{"b":{"apiKey":"x"}}}'::jsonb) AS nested,
          public.audit_metadata_is_safe('{"a":[{"ok":1},{"otp":"x"}]}'::jsonb) AS "inArray",
          public.audit_metadata_is_safe('[[{"token":"x"}]]'::jsonb) AS "arrayOfArrays",
          public.audit_metadata_is_safe('{"l1":{"l2":{"l3":{"l4":[{"l5":{"Recovery_Code":"x"}}]}}}}'::jsonb) AS deep,
          public.audit_metadata_is_safe('{"count":3,"flag":true,"none":null,"list":[1,"two",{"ok":false}]}'::jsonb) AS safe`;
const HELPER_PRIVILEGE_SQL =
  "SELECT has_function_privilege('public', 'enquiry_require_user(uuid, text[], text)', 'EXECUTE') AS allowed";

const TRIGGER_DEF = /^create trigger (\S+) (before|after|instead of) (.+?) on (\S+) for each (row|statement) execute (?:function|procedure) ([a-z_.]+)\(\)$/;

export function evaluateTriggerDefinition(spec: TriggerSpec, row: { enabled?: unknown; definition?: unknown } | undefined): SchemaCheck[] {
  const exists = row !== undefined;
  const text = typeof row?.definition === "string" ? row.definition.toLowerCase().replace(/\s+/g, " ").trim() : "";
  const match = TRIGGER_DEF.exec(text);
  const events = match ? match[3].split(" or ").map((event) => event.trim()).sort() : [];
  const definitionOk =
    match !== null &&
    match[1] === spec.name &&
    match[2] === (spec.timing ?? "before") &&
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
  const helperRows = await safe(query, HELPER_PRIVILEGE_SQL);
  const owners = (await safe(query, TABLE_OWNER_SQL)) ?? [];
  const auditPrivileges = await safe(query, AUDIT_PRIVILEGE_SQL);
  const metadataProbe = await safe(query, METADATA_PROBE_SQL);
  const columns = (await safe(query, COLUMN_CATALOG_SQL)) ?? [];
  const activitiesOwner = owners.find((row) => row.name === "enquiry_activities")?.owner;
  const redactFunction = functions.find((row) => row.name === "enquiry_activity_redact_note");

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
    ...FIXED_SEARCH_PATH_FUNCTIONS.map((name): SchemaCheck => {
      // every function of that name must be fixed: an extra overload planted in public is not accepted
      const candidates = functions.filter((candidate) => candidate.name === name);
      const ok = candidates.length > 0 && candidates.every((row) => typeof row.config === "string" && /^\{"?search_path=pg_catalog, pg_temp"?\}$/.test(row.config));
      return { name: `function-search-path:${name}`, status: ok ? "PASS" : "FAIL" };
    }),
    // the history insert guard must require BOTH the trigger depth and that the executing role is the history writer's owner;
    // a definition check (the guard cannot be probed by a read-only query): every overload of that name must contain both
    {
      name: "function-definition:appointment_request_confirmations_insert_guard-owner-check",
      status: (() => {
        const candidates = functions.filter((candidate) => candidate.name === "appointment_request_confirmations_insert_guard");
        return candidates.length > 0 && candidates.every((row) => typeof row.src === "string" && /pg_trigger_depth/.test(row.src) && /current_user/.test(row.src) && /pg_get_userbyid\(p\.proowner\)/.test(row.src)) ? "PASS" : "FAIL";
      })(),
    },
    // behavioural probe of the pure metadata guard: nested, array and array-of-array sensitive keys must be refused, safe data accepted
    {
      name: "behaviour:audit-metadata-guard-is-recursive",
      status:
        metadataProbe !== null && metadataProbe.length === 1 &&
        metadataProbe[0].top === false && metadataProbe[0].nested === false && metadataProbe[0].inArray === false &&
        metadataProbe[0].arrayOfArrays === false && metadataProbe[0].deep === false && metadataProbe[0].safe === true
          ? "PASS"
          : "FAIL",
    },
    {
      name: "privilege:public-has-no-truncate",
      status:
        truncateRows !== null && truncateRows.length === ENQUIRY_TABLES.length && truncateRows.every((row) => row.allowed === false)
          ? "PASS"
          : "FAIL",
    },
    // the redaction branch of the append-only trigger applies only when the SECURITY DEFINER function runs as the table
    // owner, so the function owner and the table owner must be the same role, and all four tables must share it
    {
      name: "owner:redaction-function-matches-table-owner",
      status:
        typeof activitiesOwner === "string" && redactFunction !== undefined && redactFunction.owner === activitiesOwner && owners.filter((row) => (ENQUIRY_TABLES as readonly string[]).includes(String(row.name))).every((row) => row.owner === activitiesOwner)
          ? "PASS"
          : "FAIL",
    },
    ...ENQUIRY_REQUIRED_COLUMNS.map(([table, column]): SchemaCheck => ({
      name: `column:${table}.${column}`,
      status: columns.some((row) => row.tbl === table && row.col === column) ? "PASS" : "FAIL",
    })),
    // bidx_key_version must be supplied by the writer from the key actually used; a static default would mislabel rows
    ...(["enquiries", "appointment_requests"] as const).map((table): SchemaCheck => {
      const row = columns.find((candidate) => candidate.tbl === table && candidate.col === "bidx_key_version");
      return {
        name: `column-no-default:${table}.bidx_key_version`,
        status: row !== undefined && row.dflt === null && row.nullable === "NO" ? "PASS" : "FAIL",
      };
    }),
    {
      name: "privilege:public-cannot-alter-audit-or-history",
      status:
        auditPrivileges !== null && auditPrivileges.length === 1 && Object.values(auditPrivileges[0]).every((value) => value === false)
          ? "PASS"
          : "FAIL",
    },
    {
      name: "privilege:public-cannot-execute-guard-helper",
      status: helperRows !== null && helperRows.length === 1 && helperRows[0].allowed === false ? "PASS" : "FAIL",
    },
    {
      name: "privilege:public-cannot-execute-redaction",
      status: redactRows !== null && redactRows.length === 1 && redactRows[0].allowed === false ? "PASS" : "FAIL",
    },
  ];
  return summarizeSchemaChecks(checks);
}

/**
 * Least-privilege check of the database role the APPLICATION connects with. Read-only. It cannot make the application use
 * that role; it lets the operator prove the role they chose is not the table owner, cannot disable triggers or truncate,
 * cannot update or delete activities, and cannot run the redaction function.
 *
 * Allowed privileges: enquiry_activities SELECT and INSERT only; enquiries, appointment_requests and data_key_registry
 * SELECT, INSERT and UPDATE (status changes need UPDATE). Everything else (DELETE, TRUNCATE, REFERENCES, TRIGGER) is excess.
 * A superuser or the table owner can always bypass triggers; that is a trust boundary, which is why they are refused here.
 */
const ALLOWED_PRIVILEGES: Record<string, readonly string[]> = {
  enquiries: ["SELECT", "INSERT", "UPDATE"],
  appointment_requests: ["SELECT", "INSERT", "UPDATE"],
  enquiry_activities: ["SELECT", "INSERT"],
  data_key_registry: ["SELECT", "INSERT", "UPDATE"],
  // S2-A: audit rows are append-only (no UPDATE), history is written only by its trigger (the runtime role only reads it)
  audit_logs: ["SELECT", "INSERT"],
  appointment_request_confirmations: ["SELECT"],
};
const ALL_PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"] as const;

export async function verifyEnquiryApplicationRole(query: SchemaQueryFn, role: string): Promise<SchemaVerificationReport> {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) {
    return summarizeSchemaChecks([{ name: "role:name-is-a-plain-lowercase-identifier", status: "FAIL" }]);
  }
  const roleRows = await safe(query, `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${role}'`);
  const exists = roleRows !== null && roleRows.length === 1;
  const owners = (await safe(query, TABLE_OWNER_SQL)) ?? [];
  const functionOwner = (await safe(query, FUNCTION_CATALOG_SQL))?.find((row) => row.name === "enquiry_activity_redact_note")?.owner;
  const ownerNames = new Set<string>([...owners.map((row) => String(row.owner)), ...(typeof functionOwner === "string" ? [functionOwner] : [])]);
  const checks: SchemaCheck[] = [
    { name: "role:exists", status: exists ? "PASS" : "FAIL" },
    { name: "role:not-superuser", status: exists && roleRows![0].rolsuper === false ? "PASS" : "FAIL" },
    { name: "role:not-bypassrls", status: exists && roleRows![0].rolbypassrls === false ? "PASS" : "FAIL" },
    { name: "role:tables-exist", status: owners.length === Object.keys(ALLOWED_PRIVILEGES).length ? "PASS" : "FAIL" },
    { name: "role:not-owner-of-enquiry-objects", status: exists && owners.length > 0 && !ownerNames.has(role) ? "PASS" : "FAIL" },
  ];
  for (const owner of ownerNames) {
    const member = await safe(query, `SELECT pg_has_role('${role}', '${owner.replace(/[^a-zA-Z0-9_]/g, "")}', 'MEMBER') AS member`);
    checks.push({ name: `role:not-member-of-owner:${owner}`, status: exists && member !== null && member[0]?.member === false ? "PASS" : "FAIL" });
  }
  for (const [table, allowed] of Object.entries(ALLOWED_PRIVILEGES)) {
    const rows = await safe(
      query,
      `SELECT ${ALL_PRIVILEGES.map((p) => `has_table_privilege('${role}', 'public.${table}', '${p}') AS "${p}"`).join(", ")}`,
    );
    for (const privilege of ALL_PRIVILEGES) {
      if (allowed.includes(privilege)) continue;
      checks.push({ name: `role:no-${privilege.toLowerCase()}:${table}`, status: exists && rows !== null && rows[0]?.[privilege] === false ? "PASS" : "FAIL" });
    }
  }
  const redact = await safe(query, `SELECT has_function_privilege('${role}', 'public.enquiry_activity_redact_note(uuid, uuid)', 'EXECUTE') AS allowed`);
  checks.push({ name: "role:cannot-execute-redaction", status: exists && redact !== null && redact[0]?.allowed === false ? "PASS" : "FAIL" });
  return summarizeSchemaChecks(checks);
}
