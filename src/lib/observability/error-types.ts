export type ErrorSeverity = "DEBUG" | "INFO" | "WARNING" | "ERROR" | "CRITICAL";

/** Broad class of failure, derived from the error code; used for filtering in the error log. */
export type ErrorCategory =
  | "FRONTEND"
  | "AUTHENTICATION"
  | "AUTHORIZATION"
  | "VALIDATION"
  | "RATE_LIMIT"
  | "DATABASE"
  | "INTEGRATION"
  | "CONFIGURATION"
  | "TIMEOUT"
  | "APPLICATION";

export type ErrorSource =
  | "FRONTEND"
  | "SERVER"
  | "SERVER_ACTION"
  | "API"
  | "DATABASE"
  | "EMAIL"
  | "CONFIGURATION"
  | "UNKNOWN";

export type ErrorCode =
  | "APP_UNEXPECTED_ERROR"
  | "CONFIG_MISSING"
  | "CONFIG_INVALID"
  | "APPOINTMENT_VALIDATION_FAILED"
  | "APPOINTMENT_ABUSE_BLOCKED"
  | "APPOINTMENT_RATE_LIMITED"
  | "RATE_LIMIT_STORE_UNAVAILABLE"
  | "RATE_LIMIT_MISCONFIGURED"
  | "SMTP_CONFIGURATION_ERROR"
  | "SMTP_CONNECTION_FAILED"
  | "SMTP_DELIVERY_FAILED"
  | "DATABASE_CONNECTION_FAILED"
  | "DATABASE_QUERY_FAILED"
  | "FRONTEND_RUNTIME_ERROR"
  | "API_REQUEST_FAILED"
  | "ERROR_REPORT_REJECTED"
  | "UNHANDLED_REJECTION"
  | "NETWORK_REQUEST_FAILED"
  | "AUTHENTICATION_FAILED"
  | "AUTHORIZATION_DENIED"
  | "REQUEST_VALIDATION_FAILED"
  | "RATE_LIMITED"
  | "UPSTREAM_TIMEOUT"
  | "API_EXCEPTION"
  | "MIDDLEWARE_EXCEPTION"
  | "MIGRATION_FAILED"
  | "DATABASE_CONSTRAINT_VIOLATION"
  | "DATABASE_TRANSACTION_FAILED"
  | "TEST_SYNTHETIC_ERROR"
  | "UNKNOWN_ERROR";

export type AppEnvironment = "development" | "staging" | "production";

/**
 * Safe operational error event. Must never contain appointment/PII/secrets.
 */
export type ErrorEvent = {
  eventId: string;
  timestamp: string;
  severity: ErrorSeverity;
  source: ErrorSource;
  code: ErrorCode;
  message: string;
  route?: string;
  operation?: string;
  environment: AppEnvironment;
  correlationId: string;
  category: ErrorCategory;
  httpMethod?: string;
  httpStatus?: number;
  exceptionType?: string;
  /** Message that is safe to STORE: never derived from an exception's text (an exception can carry data no pattern can recognise). */
  storedMessage?: string;
  /** Sanitised stack frames only (no message text); kept out of console output. */
  sanitizedStack?: string;
  /** Allow-listed, sanitised key/value context. */
  metadata?: Record<string, string | number | boolean>;
};

export type ReportExceptionInput = {
  error?: unknown;
  severity?: ErrorSeverity;
  source: ErrorSource;
  code: ErrorCode;
  message?: string;
  route?: string;
  operation?: string;
  /** When true, never send an admin email (prevents alert recursion). */
  skipEmail?: boolean;
  /** Reuse the correlation id of the request (frontend, middleware, route) instead of creating a new one. */
  correlationId?: string;
  httpMethod?: string;
  httpStatus?: number;
  /** Only allow-listed keys (see error-redaction.ts) survive; values are sanitised. */
  metadata?: Record<string, unknown>;
};

export type ReportExceptionResult = {
  correlationId: string;
  eventId: string;
  emailed: boolean;
};

export const ERROR_SEVERITY_RANK: Record<ErrorSeverity, number> = {
  DEBUG: 5,
  INFO: 10,
  WARNING: 20,
  ERROR: 30,
  CRITICAL: 40,
};
