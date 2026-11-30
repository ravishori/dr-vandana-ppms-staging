/**
 * Read-only production schema verification.
 * Never prints DATABASE_URL or credentials. Does not migrate or mutate schema.
 *
 * Appointment integrity: presence of btree_gist and appointments_blocking_occupied_excl
 * is mandatory. Historical drizzle/0003 may NOTICE-skip the exclusion constraint;
 * migrate/verify gates must fail closed when the catalog invariant is absent or wrong.
 */

export type SchemaCheckStatus = "PASS" | "FAIL";

export type SchemaCheck = {
  name: string;
  status: SchemaCheckStatus;
};

export type SchemaVerificationReport = {
  status: "PASS" | "FAIL" | "NOT CONFIGURED";
  checks: SchemaCheck[];
};

export type SchemaQueryFn = (sql: string) => Promise<Record<string, unknown>[]>;

export type ConstraintCatalogRow = {
  name: string;
  contype?: string | null;
  relname?: string | null;
  definition?: string | null;
};

export const REQUIRED_TABLES = [
  "users",
  "roles",
  "permissions",
  "user_roles",
  "role_permissions",
  "patient_profiles",
  "psychologist_profiles",
  "sessions",
  "email_verifications",
  "phone_verifications",
  "otp_attempts",
  "password_reset_tokens",
  "mfa_credentials",
  "mfa_recovery_codes",
  "audit_logs",
  "security_events",
  "appointment_types",
  "practice_appointment_settings",
  "practice_hours",
  "practice_hour_breaks",
  "availability_exceptions",
  "appointments",
  "appointment_history",
  "appointment_notification_outbox",
  "appointment_notification_deliveries",
  "appointment_notification_attempts",
  "booking_idempotency",
] as const;

export const REQUIRED_EXTENSIONS = ["btree_gist"] as const;

export const REQUIRED_CONSTRAINTS = [
  "appointments_blocking_occupied_excl",
] as const;

/**
 * Statuses that must appear in the exclusion WHERE predicate.
 * Must match drizzle/0003 and BLOCKING_STATUSES (CANCELLED/REJECTED/etc. must not block).
 */
export const EXCLUSION_BLOCKING_STATUSES = [
  "PENDING",
  "CONFIRMED",
  "RESCHEDULE_REQUESTED",
] as const;

/** Terminal statuses that must not appear in the exclusion blocking predicate. */
export const EXCLUSION_NON_BLOCKING_STATUSES = [
  "CANCELLED",
  "REJECTED",
  "COMPLETED",
  "NO_SHOW",
  "REQUESTED",
] as const;

export const REQUIRED_INDEXES = [
  "booking_idempotency_user_op_key_uidx",
  "appointment_delivery_outbox_channel_role_uidx",
  "appointments_public_id_uidx",
  "availability_exceptions_full_day_uidx",
] as const;

/**
 * Migration 0008 (availability configuration). Each must exist AND be validated: a constraint left
 * `NOT VALID` would not protect existing rows, so it fails verification like a missing one.
 */
export const REQUIRED_AVAILABILITY_CONSTRAINTS = [
  "availability_exceptions_shape_check",
  "appointment_types_duration_bounds_check",
  "appointment_types_buffer_bounds_check",
  "practice_settings_granularity_bounds_check",
  "practice_settings_advance_bounds_check",
] as const;

export const FULL_DAY_CLOSURE_INDEX = "availability_exceptions_full_day_uidx";

export function evaluateAvailabilityConstraints(rows: ConstraintCatalogRow[]): SchemaCheck[] {
  return REQUIRED_AVAILABILITY_CONSTRAINTS.flatMap((name): SchemaCheck[] => {
    const row = rows.find((candidate) => candidate.name === name);
    const validated =
      row !== undefined &&
      row.contype === "c" &&
      typeof row.definition === "string" &&
      row.definition.length > 0 &&
      !/\bnot valid\b/i.test(row.definition);
    return [
      { name: `constraint:${name}`, status: row ? "PASS" : "FAIL" },
      { name: `constraint-validated:${name}`, status: validated ? "PASS" : "FAIL" },
    ];
  });
}

/** The closure index must be UNIQUE, partial on FULL_DAY_CLOSURE, over (psychologist, date). */
export function evaluateFullDayClosureIndex(definition: string | null | undefined): SchemaCheck {
  const text = (definition ?? "").toLowerCase().replace(/\s+/g, " ");
  const ok =
    text.includes("create unique index") &&
    text.includes("psychologist_user_id") &&
    text.includes("local_date") &&
    text.includes("full_day_closure");
  return { name: `index-definition:${FULL_DAY_CLOSURE_INDEX}`, status: ok ? "PASS" : "FAIL" };
}

/**
 * Migration 0009 (enquiry core). Verified only when requested (`includeEnquiry`), because a database that has not yet
 * received 0009 is a valid database for code that does not use enquiry storage. Every constraint must exist and be
 * validated; the two guard triggers and the unique indexes must exist.
 */
export const REQUIRED_ENQUIRY_TABLES = ["enquiries", "appointment_requests", "enquiry_activities", "data_key_registry"] as const;

export const REQUIRED_ENQUIRY_CONSTRAINTS = [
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
  "enquiries_public_id_format_check",
  "enquiries_mobile_bidx_format_check",
  "enquiries_email_bidx_format_check",
  "enquiries_idempotency_hash_format_check",
  "enquiries_key_version_check",
  "enquiries_email_pair_check",
  "enquiries_email_method_check",
  "enquiries_closed_at_check",
  "enquiries_privacy_version_check",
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
  "appointment_requests_public_id_format_check",
  "appointment_requests_mobile_bidx_format_check",
  "appointment_requests_email_bidx_format_check",
  "appointment_requests_idempotency_hash_format_check",
  "appointment_requests_key_version_check",
  "appointment_requests_email_pair_check",
  "appointment_requests_email_method_check",
  "appointment_requests_closed_at_check",
  "appointment_requests_privacy_version_check",
  "appointment_requests_confirmation_check",
  "appointment_requests_confirmation_pair_check",
  "appointment_requests_guardian_check",
  "appointment_requests_previous_detail_check",
  "enquiry_activities_one_parent_check",
  "enquiry_activities_type_check",
  "enquiry_activities_note_format_check",
  "enquiry_activities_note_required_check",
  "enquiry_activities_status_change_check",
  "enquiry_activities_status_label_check",
] as const;

export const REQUIRED_ENQUIRY_INDEXES = [
  "enquiries_public_id_uidx",
  "enquiries_idempotency_hash_uidx",
  "appointment_requests_public_id_uidx",
  "appointment_requests_idempotency_hash_uidx",
] as const;

export const REQUIRED_ENQUIRY_TRIGGERS = ["appointment_requests_confirmation_guard", "enquiry_activities_no_update"] as const;

export function evaluateEnquiryConstraints(rows: ConstraintCatalogRow[]): SchemaCheck[] {
  return REQUIRED_ENQUIRY_CONSTRAINTS.flatMap((name): SchemaCheck[] => {
    const row = rows.find((candidate) => candidate.name === name);
    const validated =
      row !== undefined &&
      row.contype === "c" &&
      typeof row.definition === "string" &&
      row.definition.length > 0 &&
      !/(^|[^a-z])not valid($|[^a-z])/i.test(row.definition);
    return [
      { name: `constraint:${name}`, status: row ? "PASS" : "FAIL" },
      { name: `constraint-validated:${name}`, status: validated ? "PASS" : "FAIL" },
    ];
  });
}

export const REQUIRED_TRIGGERS = ["appointment_history_no_update"] as const;

export const CONSTRAINT_CATALOG_SQL = `
SELECT c.conname AS name,
       c.contype::text AS contype,
       cl.relname AS relname,
       pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
JOIN pg_class cl ON cl.oid = c.conrelid
JOIN pg_namespace n ON n.oid = cl.relnamespace
WHERE n.nspname = 'public'
`.replace(/\s+/g, " ").trim();

function asName(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asOptionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function namesFrom(rows: Record<string, unknown>[], key: string): Set<string> {
  return new Set(
    rows.map((row) => asName(row[key])).filter((name): name is string => Boolean(name)),
  );
}

function checksFor(
  required: readonly string[],
  present: Set<string>,
  prefix: string,
): SchemaCheck[] {
  return required.map((name) => ({
    name: `${prefix}:${name}`,
    status: present.has(name) ? "PASS" : "FAIL",
  }));
}

function normalizeSqlFragment(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Match status tokens as SQL string literals only.
 * Do not use bare substring search — REQUESTED is a substring of RESCHEDULE_REQUESTED.
 */
function definitionIncludesStatus(definitionUpper: string, status: string): boolean {
  return (
    definitionUpper.includes(`'${status}'`) ||
    definitionUpper.includes(`"${status}"`)
  );
}

/**
 * Semantic checks for appointments_blocking_occupied_excl.
 * Avoids brittle full-string equality; PostgreSQL normalizes formatting.
 */
export function evaluateAppointmentsBlockingOccupiedExclusion(
  row: ConstraintCatalogRow | undefined,
): SchemaCheck[] {
  const presenceName = "constraint:appointments_blocking_occupied_excl";
  const def = (suffix: string) =>
    `constraint-def:appointments_blocking_occupied_excl:${suffix}`;

  if (!row || row.name !== "appointments_blocking_occupied_excl") {
    return [
      { name: presenceName, status: "FAIL" },
      { name: def("exclusion-type"), status: "FAIL" },
      { name: def("table"), status: "FAIL" },
      { name: def("gist"), status: "FAIL" },
      { name: def("psychologist"), status: "FAIL" },
      { name: def("occupied-range"), status: "FAIL" },
      { name: def("blocking-statuses"), status: "FAIL" },
    ];
  }

  const definition = asOptionalString(row.definition) ?? "";
  const normalized = normalizeSqlFragment(definition);
  const upper = definition.toUpperCase();

  const blockingOk = EXCLUSION_BLOCKING_STATUSES.every((status) =>
    definitionIncludesStatus(upper, status),
  );
  const nonBlockingLeaked = EXCLUSION_NON_BLOCKING_STATUSES.some((status) =>
    definitionIncludesStatus(upper, status),
  );

  return [
    { name: presenceName, status: "PASS" },
    {
      name: def("exclusion-type"),
      status: row.contype === "x" ? "PASS" : "FAIL",
    },
    {
      name: def("table"),
      status: row.relname === "appointments" ? "PASS" : "FAIL",
    },
    {
      name: def("gist"),
      status: /\busing\s+gist\b/.test(normalized) ? "PASS" : "FAIL",
    },
    {
      name: def("psychologist"),
      status: normalized.includes("psychologist_user_id") ? "PASS" : "FAIL",
    },
    {
      name: def("occupied-range"),
      status:
        normalized.includes("tstzrange") &&
        normalized.includes("occupied_starts_at") &&
        normalized.includes("occupied_ends_at")
          ? "PASS"
          : "FAIL",
    },
    {
      name: def("blocking-statuses"),
      status: blockingOk && !nonBlockingLeaked ? "PASS" : "FAIL",
    },
  ];
}

/** Representative pg_get_constraintdef output (formatting may vary by PG version). */
export const CANONICAL_BLOCKING_OCCUPIED_EXCL_DEFINITION =
  "EXCLUDE USING gist (psychologist_user_id WITH =, tstzrange(occupied_starts_at, occupied_ends_at, '[)'::text) WITH &&) WHERE ((status)::text = ANY ((ARRAY['PENDING'::character varying, 'CONFIRMED'::character varying, 'RESCHEDULE_REQUESTED'::character varying])::text[]))";

export function summarizeSchemaChecks(checks: SchemaCheck[]): SchemaVerificationReport {
  const failed = checks.some((check) => check.status === "FAIL");
  return {
    status: failed ? "FAIL" : "PASS",
    checks,
  };
}

function constraintRowFrom(row: Record<string, unknown>): ConstraintCatalogRow | undefined {
  const name = asName(row.name);
  if (!name) {
    return undefined;
  }
  return {
    name,
    contype: asOptionalString(row.contype),
    relname: asOptionalString(row.relname),
    definition: asOptionalString(row.definition),
  };
}

export async function verifyPracticeSchema(
  query: SchemaQueryFn,
  options: { includeEnquiry?: boolean } = {},
): Promise<SchemaVerificationReport> {
  const tables = namesFrom(
    await query(
      "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'",
    ),
    "name",
  );
  const extensions = namesFrom(
    await query("SELECT extname AS name FROM pg_extension"),
    "name",
  );
  const constraintCatalog = await query(CONSTRAINT_CATALOG_SQL);
  const indexRows = await query(
    "SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = 'public'",
  );
  const indexes = namesFrom(indexRows, "name");
  const fullDayIndexRow = indexRows.find((row) => row.name === FULL_DAY_CLOSURE_INDEX);
  const triggers = namesFrom(
    await query("SELECT tgname AS name FROM pg_trigger WHERE NOT tgisinternal"),
    "name",
  );

  const exclusionCatalogRow = constraintCatalog
    .map(constraintRowFrom)
    .find((row) => row?.name === "appointments_blocking_occupied_excl");

  const checks = [
    ...checksFor(REQUIRED_TABLES, tables, "table"),
    ...checksFor(REQUIRED_EXTENSIONS, extensions, "extension"),
    ...evaluateAppointmentsBlockingOccupiedExclusion(exclusionCatalogRow),
    ...evaluateAvailabilityConstraints(constraintCatalog.map(constraintRowFrom).filter((row): row is ConstraintCatalogRow => row !== undefined)),
    ...checksFor(REQUIRED_INDEXES, indexes, "index"),
    evaluateFullDayClosureIndex(asOptionalString(fullDayIndexRow?.definition)),
    ...checksFor(REQUIRED_TRIGGERS, triggers, "trigger"),
    ...(options.includeEnquiry
      ? [
          ...checksFor(REQUIRED_ENQUIRY_TABLES, tables, "table"),
          ...evaluateEnquiryConstraints(
            constraintCatalog.map(constraintRowFrom).filter((row): row is ConstraintCatalogRow => row !== undefined),
          ),
          ...checksFor(REQUIRED_ENQUIRY_INDEXES, indexes, "index"),
          ...checksFor(REQUIRED_ENQUIRY_TRIGGERS, triggers, "trigger"),
        ]
      : []),
  ];
  return summarizeSchemaChecks(checks);
}

export function formatSchemaVerification(report: SchemaVerificationReport): string {
  const lines = [
    `SCHEMA ${report.status}`,
    ...report.checks.map((check) => `${check.status} ${check.name}`),
  ];
  return lines.join("\n");
}

/** All PASS definition checks for a correctly shaped exclusion row (for unit fixtures). */
export function passingExclusionDefinitionChecks(): SchemaCheck[] {
  return evaluateAppointmentsBlockingOccupiedExclusion({
    name: "appointments_blocking_occupied_excl",
    contype: "x",
    relname: "appointments",
    definition: CANONICAL_BLOCKING_OCCUPIED_EXCL_DEFINITION,
  });
}
