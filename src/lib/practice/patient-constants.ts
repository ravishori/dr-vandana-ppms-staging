/** Pure constants shared by the patient pages (safe to import from client components). */
export const PATIENT_STATUS_LABELS: Record<string, string> = {
  PENDING_VERIFICATION: "Awaiting verification",
  ACTIVE: "Active",
  SUSPENDED: "Suspended",
  DISABLED: "Archived",
};
export const GENDER_OPTIONS = ["FEMALE", "MALE", "NON_BINARY", "OTHER", "PREFER_NOT_TO_SAY"] as const;
export const GENDER_LABELS: Record<string, string> = {
  FEMALE: "Female",
  MALE: "Male",
  NON_BINARY: "Non-binary",
  OTHER: "Other",
  PREFER_NOT_TO_SAY: "Prefer not to say",
};
export const STATUS_REASONS = ["REQUESTED_BY_PATIENT", "ADMINISTRATIVE", "DUPLICATE_RECORD", "OTHER"] as const;
export const STATUS_REASON_LABELS: Record<(typeof STATUS_REASONS)[number], string> = {
  REQUESTED_BY_PATIENT: "Requested by the patient",
  ADMINISTRATIVE: "Administrative",
  DUPLICATE_RECORD: "Duplicate record",
  OTHER: "Other",
};

/** Status moves a psychologist may make. PENDING_VERIFICATION is the patient's to complete; DISABLED (archived) is final here. */
export const ALLOWED_STATUS_MOVES: Record<string, readonly string[]> = {
  ACTIVE: ["SUSPENDED", "DISABLED"],
  SUSPENDED: ["ACTIVE", "DISABLED"],
};

