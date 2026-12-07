import type {
  AppEnvironment,
  ErrorCode,
  ErrorEvent,
  ErrorSeverity,
  ReportExceptionInput,
  ReportExceptionResult,
} from "@/lib/observability/error-types";
import { sendErrorAlertEmail } from "@/lib/observability/error-mailer";
import { persistErrorEvent } from "@/lib/observability/error-store";
import { acceptCorrelationId, categoryForCode, sanitizeMetadata, sanitizeStack } from "@/lib/observability/error-redaction";
import { logErrorEvent, logStructured } from "@/lib/observability/logger";
import {
  safeErrorMessage,
  safeErrorName,
  sanitizeErrorText,
  sanitizeOperation,
  sanitizeRoute,
} from "@/lib/observability/error-sanitizer";

function resolveEnvironment(): AppEnvironment {
  const explicit = process.env.APP_ENV?.trim().toLowerCase();
  if (explicit === "staging" || explicit === "production" || explicit === "development") {
    return explicit;
  }
  return process.env.NODE_ENV === "production" ? "production" : "development";
}

export function createCorrelationId(): string {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replaceAll("-", "").slice(0, 12)
      : Math.random().toString(16).slice(2, 14);
  return `ERR-${id}`;
}

function defaultSeverity(
  source: ReportExceptionInput["source"],
  code: ErrorCode,
): ErrorSeverity {
  if (code === "SMTP_CONFIGURATION_ERROR" || code === "CONFIG_MISSING") {
    return "CRITICAL";
  }
  if (source === "CONFIGURATION") {
    return "ERROR";
  }
  if (source === "FRONTEND") {
    return "ERROR";
  }
  return "ERROR";
}

function defaultMessage(code: ErrorCode, error: unknown): string {
  const fromError = safeErrorMessage(error, "");
  if (fromError) {
    return fromError;
  }
  return genericMessage(code);
}

function genericMessage(code: ErrorCode): string {
  switch (code) {
    case "SMTP_DELIVERY_FAILED":
      return "Email delivery failed.";
    case "SMTP_CONFIGURATION_ERROR":
      return "Email configuration is incomplete.";
    case "FRONTEND_RUNTIME_ERROR":
      return "A frontend runtime error occurred.";
    case "CONFIG_MISSING":
      return "Required configuration is missing.";
    default:
      return "An unexpected application error occurred.";
  }
}

/**
 * Normalize an arbitrary exception into a privacy-safe ErrorEvent.
 */
export function normalizeError(input: ReportExceptionInput): ErrorEvent {
  const correlationId = acceptCorrelationId(input.correlationId) ?? createCorrelationId();
  const eventId = createCorrelationId().replace("ERR-", "EVT-");
  const severity =
    input.severity ?? defaultSeverity(input.source, input.code);
  // In production the text of an exception is never logged or emailed (it can carry data no pattern recognises); during
  // development its sanitised text helps debugging.
  const message = sanitizeErrorText(
    input.message ??
      (process.env.NODE_ENV === "production" ? genericMessage(input.code) : defaultMessage(input.code, input.error)),
    400,
  );

  return {
    eventId,
    timestamp: new Date().toISOString(),
    severity,
    source: input.source,
    code: input.code,
    message,
    route: sanitizeRoute(input.route),
    operation: sanitizeOperation(input.operation),
    environment: resolveEnvironment(),
    correlationId,
    storedMessage: sanitizeErrorText(input.message ?? genericMessage(input.code), 400),
    category: categoryForCode(input.code),
    httpMethod: typeof input.httpMethod === "string" && /^[A-Z]{3,7}$/.test(input.httpMethod) ? input.httpMethod : undefined,
    httpStatus: Number.isInteger(input.httpStatus) && (input.httpStatus as number) >= 100 && (input.httpStatus as number) <= 599 ? input.httpStatus : undefined,
    exceptionType: input.error === undefined ? undefined : safeErrorName(input.error),
    sanitizedStack: sanitizeStack(input.error),
    metadata: sanitizeMetadata(input.metadata),
  };
}

/**
 * Central exception reporter: sanitize → log → optional admin email.
 * Never throws. Never logs appointment payloads or secrets.
 */
export async function reportException(
  input: ReportExceptionInput,
): Promise<ReportExceptionResult> {
  try {
    const event = normalizeError(input);
    logErrorEvent(event);
    // Database copy: independent of the file log written by logErrorEvent; a failure here is silent and never recursive.
    await persistErrorEvent(event);

    const stack = process.env.NODE_ENV === "production" ? undefined : sanitizeStack(input.error, 1200);
    if (stack) {
      logStructured("DEBUG", {
        correlationId: event.correlationId,
        errorName: safeErrorName(input.error),
        stack,
      });
    }

    let emailed = false;
    if (!input.skipEmail) {
      const alert = await sendErrorAlertEmail(event);
      emailed = alert.sent;
    }

    return {
      correlationId: event.correlationId,
      eventId: event.eventId,
      emailed,
    };
  } catch {
    // Absolute last resort — never crash the application.
    try {
      logStructured("ERROR", {
        code: "APP_UNEXPECTED_ERROR",
        message: "Exception reporter failed safely.",
        source: "UNKNOWN",
      });
    } catch {
      // ignore
    }
    const fallbackId = createCorrelationId();
    return {
      correlationId: fallbackId,
      eventId: fallbackId.replace("ERR-", "EVT-"),
      emailed: false,
    };
  }
}

/**
 * Future database adapters can call this helper with safe metadata only.
 * Do not pass SQL text, params, or records.
 */
export async function reportDatabaseException(input: {
  code: "DATABASE_CONNECTION_FAILED" | "DATABASE_QUERY_FAILED";
  operation: string;
  message?: string;
  error?: unknown;
  route?: string;
}): Promise<ReportExceptionResult> {
  return reportException({
    source: "DATABASE",
    code: input.code,
    operation: input.operation,
    message: input.message ?? "A database operation failed.",
    route: input.route,
    error: input.error,
  });
}
