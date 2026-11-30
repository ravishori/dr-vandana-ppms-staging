/**
 * Shared test personas (QA-Foundation Q1). Pure data: no I/O, no secrets.
 * Emails use the reserved `.invalid`/`.test` TLDs and never real addresses; passwords are generated per run by
 * `factories.ts` through `credentials.ts`, never written here.
 *
 * Permission boundaries these personas must reflect (approved design):
 *  - PSYCHOLOGIST: practice and availability management; clinical permissions are not granted in this release.
 *  - SUPER_ADMIN ("administrator"): governed by the existing SUPER_ADMIN grants; no clinical access.
 *  - STAFF: reserved operational role with NO permissions and no practice login path in Phase 1.
 *  - PATIENT: own data only.
 *  - Anonymous public submitter: no principal at all.
 */
export type PrivilegedRole = "PSYCHOLOGIST" | "SUPER_ADMIN" | "STAFF";

export type PrivilegedPersona = {
  key: string;
  role: PrivilegedRole;
  email: string;
  displayName: string;
};

export const PSYCHOLOGIST_PERSONAS = {
  primary: { key: "psychologist.primary", role: "PSYCHOLOGIST", email: "vandana@example.test", displayName: "Dr. Vandana Rajiv Chaudhary" },
  second: { key: "psychologist.second", role: "PSYCHOLOGIST", email: "other-psy@example.test", displayName: "Other Psychologist" },
} as const satisfies Record<string, PrivilegedPersona>;

export const PORTAL_PERSONAS = {
  staff: { key: "portal.staff", role: "STAFF", email: "staff@example.test", displayName: "Practice Staff" },
  administrator: { key: "portal.administrator", role: "SUPER_ADMIN", email: "administrator@example.test", displayName: "Practice Administrator" },
} as const satisfies Record<string, PrivilegedPersona>;

export type PatientPersona = { key: string; email: string; mobile: string; displayName: string };

export const PATIENT_PERSONAS = {
  standard: { key: "patient.standard", email: "patient-a@example.test", mobile: "9876543210", displayName: "Patient A" },
  second: { key: "patient.second", email: "patient-b@example.test", mobile: "9876543211", displayName: "Patient B" },
} as const satisfies Record<string, PatientPersona>;

/** The anonymous public submitter has no account and no principal. Addresses are RFC 5737 documentation ranges. */
export const ANONYMOUS_SUBMITTER = {
  key: "public.anonymous",
  principal: null,
  ips: ["198.51.100.10", "198.51.100.11", "203.0.113.50"],
} as const;
