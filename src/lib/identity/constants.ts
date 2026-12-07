export const USER_STATUSES = [
  "PENDING_VERIFICATION",
  "ACTIVE",
  "SUSPENDED",
  "DISABLED",
] as const;

export type UserStatus = (typeof USER_STATUSES)[number];

export const ROLES = [
  "SUPER_ADMIN",
  "ADMIN",
  "PSYCHOLOGIST",
  "STAFF",
  "PATIENT",
] as const;

export type RoleName = (typeof ROLES)[number];

export const PRACTICE_PERMISSIONS = [
  "MANAGE_PRACTICE_SETTINGS",
  "MANAGE_CONTACT_SETTINGS",
  "MANAGE_LOCATION_SETTINGS",
  "MANAGE_APPOINTMENT_SETTINGS",
  "MANAGE_NOTIFICATION_SETTINGS",
  "MANAGE_PUBLIC_SITE_SETTINGS",
  "MANAGE_USERS",
  "MANAGE_ROLES",
  "VIEW_AUDIT_LOGS",
  "MANAGE_SYSTEM_SETTINGS",
] as const;

export const CLINICAL_PERMISSIONS = [
  "VIEW_CLINICAL_RECORDS",
  "VIEW_PRIVATE_CLINICAL_NOTES",
  "MANAGE_CLINICAL_NOTES",
  "VIEW_CLINICAL_DOCUMENTS",
  "MANAGE_CLINICAL_DOCUMENTS",
] as const;

/**
 * Administrative permissions (migration 0014). Kept to what the portals actually enforce; the ten practice permissions above
 * are reused where their meaning already fits (MANAGE_ROLES for grant changes, MANAGE_SYSTEM_SETTINGS for configuration).
 */
export const ADMIN_PERMISSIONS = [
  "VIEW_ERRORS",
  "RESOLVE_ERRORS",
  "VIEW_ERROR_TECHNICAL_DETAILS",
  "VIEW_SECURITY_LOGS",
  "VIEW_ADMIN_ACTIVITY",
  "VIEW_SYSTEM_HEALTH",
  "VIEW_REPORTS",
  "VIEW_ALL_APPOINTMENTS",
  "VIEW_MESSAGE_STATUS",
  "MANAGE_STAFF_ACCOUNTS",
  "MANAGE_ADMIN_ACCOUNTS",
  "VIEW_FRONTDESK_APPOINTMENTS",
] as const;

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

export type PracticePermission = (typeof PRACTICE_PERMISSIONS)[number];
export type ClinicalPermission = (typeof CLINICAL_PERMISSIONS)[number];
export type PermissionName = PracticePermission | AdminPermission | ClinicalPermission;

/** Internal (non-patient, non-psychologist) roles and the portal each one signs in to. */
export const INTERNAL_ROLES = ["SUPER_ADMIN", "ADMIN", "STAFF"] as const;
export type InternalRole = (typeof INTERNAL_ROLES)[number];
export const PORTAL_BY_ROLE: Record<InternalRole, "super-admin" | "admin" | "staff"> = {
  SUPER_ADMIN: "super-admin",
  ADMIN: "admin",
  STAFF: "staff",
};

/** Permissions a SUPER_ADMIN may grant to each role (never SUPER_ADMIN-only powers, never clinical, never anything to STAFF beyond front desk). */
export const GRANTABLE_PERMISSIONS: Record<"ADMIN" | "STAFF", readonly PermissionName[]> = {
  ADMIN: [
    "VIEW_ERRORS",
    "RESOLVE_ERRORS",
    "VIEW_ERROR_TECHNICAL_DETAILS",
    "VIEW_SYSTEM_HEALTH",
    "VIEW_REPORTS",
    "VIEW_ALL_APPOINTMENTS",
    "VIEW_MESSAGE_STATUS",
    "MANAGE_STAFF_ACCOUNTS",
  ],
  STAFF: ["VIEW_FRONTDESK_APPOINTMENTS", "VIEW_MESSAGE_STATUS"],
};

export const MFA_REQUIRED_ROLES: readonly RoleName[] = [
  "SUPER_ADMIN",
  "ADMIN",
  "STAFF",
  "PSYCHOLOGIST",
];

export const PRACTICE_SESSION_COOKIE = "drv_practice_session";
/** One cookie per internal portal so a session of one portal is never accepted by another. */
export const SUPER_ADMIN_SESSION_COOKIE = "drv_superadmin_session";
export const ADMIN_SESSION_COOKIE = "drv_admin_session";
export const STAFF_SESSION_COOKIE = "drv_staff_session";
/** Separate cookie for patients so a patient and a psychologist session can never be confused. */
export const PATIENT_SESSION_COOKIE = "drv_patient_session";

export const PUBLIC_ID_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export const SECURITY_EVENT_TYPES = [
  "LOGIN_SUCCESS",
  "LOGIN_FAILURE",
  "LOGOUT",
  "PASSWORD_CHANGED",
  "PASSWORD_CHANGE_FAILURE",
  "PASSWORD_RESET",
  "EMAIL_VERIFIED",
  "PHONE_VERIFIED",
  "MFA_ENABLED",
  "MFA_DISABLED",
  "MFA_FAILURE",
  "SESSION_REVOKED",
  "ACCOUNT_SUSPENDED",
  "ROLE_CHANGED",
  "REGISTRATION",
  "EMAIL_VERIFICATION_RESEND",
  "OTP_SENT",
  "OTP_FAILURE",
  "OTP_REQUESTED",
  "OTP_DELIVERY_SUCCESS",
  "OTP_DELIVERY_FAILURE",
  "OTP_VERIFICATION_SUCCESS",
  "OTP_VERIFICATION_FAILURE",
  "OTP_EXPIRED",
  "OTP_RATE_LIMITED",
  "SENSITIVE_OPERATION_CONFIRMED",
  "SENSITIVE_OPERATION_REJECTED",
] as const;

export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];

export const SAFE_MESSAGES = {
  registrationFailure:
    "We couldn't complete registration. Please check your details and try again.",
  genericAuthFailure: "The email or password is not correct.",
  accountUnavailable: "This account is not available.",
  verificationIncomplete:
    "Please complete email and mobile verification before signing in.",
  verificationInvalid:
    "This verification link is not valid or has expired.",
  otpInvalid: "That code is not valid. Please try again.",
  otpUnavailable: "We couldn't send a verification code just now. Please try again later.",
  rateLimited: "Please wait a little while before trying again.",
  passwordResetAccepted:
    "If the account is eligible, a verification message has been sent.",
  passwordResetInvalid: "This reset link is not valid or has expired.",
  passwordResetOtpInvalid:
    "That verification code is not valid. Please try again.",
  mfaRequired: "Additional verification is required to continue.",
  mfaInvalid: "That verification code is not valid. Please try again.",
  mfaLocked: "Too many attempts. Please wait before trying again.",
  notConfigured: "This service is not available yet.",
  unauthorized: "You do not have access to that.",
  csrfOrSession: "Your session could not be verified. Please sign in again.",
} as const;
