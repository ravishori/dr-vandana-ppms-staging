import { sanitizeErrorText } from "@/lib/observability/error-sanitizer";
import type { ErrorCategory, ErrorCode } from "@/lib/observability/error-types";

/**
 * Privacy controls for everything that reaches a log file, the console or the error table.
 *  - metadata is ALLOW-LISTED: only the keys below survive, each value is a short sanitised scalar;
 *  - free-form log payloads are redacted structurally (sensitive keys dropped, emails, phone numbers, tokens masked);
 *  - stack traces keep frames only (the message line can contain personal data) with absolute paths shortened.
 */
export const ALLOWED_METADATA_KEYS = [
  "operation",
  "component",
  "attempt",
  "durationMs",
  "provider",
  "errorCode",
  "channel",
  "recipientRole",
  "eventKey",
  "status",
  "count",
  "reason",
  "template",
  "appointmentReference",
  "table",
  "constraint",
] as const;

const SENSITIVE_KEY =
  /(password|passwd|secret|token|authorization|cookie|api[_-]?key|smtp|credential|connectionstring|bearer|session|requestbody|formdata|body|payload|email|phone|mobile|fullname|displayname|patientname|address|diagnos|symptom|clinical)/i;
// keys that are safe although they match the broad pattern above
const SAFE_KEYS = new Set<string>(["operation", "component", "errorCode", "eventKey", "template", "channel", "reason", "status", "constraint", "table", "provider", "recipientRole"]);

export function sanitizeMetadata(input: Record<string, unknown> | undefined): Record<string, string | number | boolean> | undefined {
  if (!input) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const key of ALLOWED_METADATA_KEYS) {
    const value = input[key];
    if (typeof value === "string") out[key] = sanitizeErrorText(value, 120);
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "boolean") out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE = /\b(?:\+?\d[\d\s().-]{8,}\d)\b/g;

function maskString(value: string): string {
  return sanitizeErrorText(value.replace(EMAIL, "[redacted-email]").replace(PHONE, "[redacted-phone]"), 300);
}

/** Structural redaction for free-form structured-log payloads. Depth and size are bounded. */
export function redactPayload(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[truncated]";
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return maskString(value);
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redactPayload(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      if (SENSITIVE_KEY.test(key) && !SAFE_KEYS.has(key)) {
        out[key] = "[redacted]";
        continue;
      }
      out[key] = redactPayload(inner, depth + 1);
    }
    return out;
  }
  return undefined;
}

/** Frames only, relative paths, no message line, bounded. Returns undefined when there is nothing safe to keep. */
export function sanitizeStack(error: unknown, maxLength = 2000): string | undefined {
  const stack = error instanceof Error ? error.stack : undefined;
  if (!stack) return undefined;
  const frames = stack
    .split("\n")
    .filter((line) => /^\s*at\s/.test(line))
    .slice(0, 12)
    .map((line) =>
      line
        .replace(/[A-Za-z]:\\[^\s)]*?([^\\/\s)]+:\d+:\d+)/g, "…/$1")
        .replace(/\/(?:[^\s/)]+\/)+([^\s/)]+:\d+:\d+)/g, "…/$1")
        .replace(/file:\/\/\S*?([^\s/)]+:\d+:\d+)/g, "…/$1"),
    );
  const text = sanitizeErrorText(frames.join("\n").replace(/\n/g, " ⏎ "), maxLength).replace(/ ⏎ /g, "\n");
  return text.length > 0 ? text : undefined;
}

const CATEGORY_BY_CODE: Partial<Record<ErrorCode, ErrorCategory>> = {
  FRONTEND_RUNTIME_ERROR: "FRONTEND",
  UNHANDLED_REJECTION: "FRONTEND",
  NETWORK_REQUEST_FAILED: "FRONTEND",
  AUTHENTICATION_FAILED: "AUTHENTICATION",
  AUTHORIZATION_DENIED: "AUTHORIZATION",
  REQUEST_VALIDATION_FAILED: "VALIDATION",
  APPOINTMENT_VALIDATION_FAILED: "VALIDATION",
  ERROR_REPORT_REJECTED: "VALIDATION",
  RATE_LIMITED: "RATE_LIMIT",
  APPOINTMENT_RATE_LIMITED: "RATE_LIMIT",
  APPOINTMENT_ABUSE_BLOCKED: "RATE_LIMIT",
  RATE_LIMIT_STORE_UNAVAILABLE: "RATE_LIMIT",
  RATE_LIMIT_MISCONFIGURED: "CONFIGURATION",
  DATABASE_CONNECTION_FAILED: "DATABASE",
  DATABASE_QUERY_FAILED: "DATABASE",
  DATABASE_CONSTRAINT_VIOLATION: "DATABASE",
  DATABASE_TRANSACTION_FAILED: "DATABASE",
  MIGRATION_FAILED: "DATABASE",
  SMTP_CONNECTION_FAILED: "INTEGRATION",
  SMTP_DELIVERY_FAILED: "INTEGRATION",
  SMTP_CONFIGURATION_ERROR: "CONFIGURATION",
  CONFIG_MISSING: "CONFIGURATION",
  CONFIG_INVALID: "CONFIGURATION",
  UPSTREAM_TIMEOUT: "TIMEOUT",
};

export function categoryForCode(code: ErrorCode): ErrorCategory {
  return CATEGORY_BY_CODE[code] ?? "APPLICATION";
}

/** A correlation id supplied by a caller is accepted only in this safe shape; anything else is replaced. */
export const CORRELATION_ID_PATTERN = /^[A-Za-z0-9_.:-]{8,64}$/;
export function acceptCorrelationId(value: string | null | undefined): string | undefined {
  return typeof value === "string" && CORRELATION_ID_PATTERN.test(value) ? value : undefined;
}
