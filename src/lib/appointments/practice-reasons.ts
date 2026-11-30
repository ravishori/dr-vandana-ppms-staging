import type { OPERATIONAL_CANCEL_REASON_CODES } from "@/lib/appointments/constants";

/** Pure labels for the reason codes (safe to import from client components). */
export const PRACTICE_REASON_LABELS: Record<(typeof OPERATIONAL_CANCEL_REASON_CODES)[number], string> = {
  SCHEDULING_CONFLICT: "Scheduling conflict",
  PATIENT_UNAVAILABLE: "Patient unavailable",
  OTHER: "Other",
};
