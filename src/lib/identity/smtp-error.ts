/**
 * Safe classification of SMTP failures for operators.
 *
 * The result is one of a fixed set of labels. It is derived ONLY from the error's machine fields
 * (`code`, `responseCode`, the enhanced status code such as 5.4.5 and `command`) and never copies
 * any message text, address, credential, one-time code or server response into the output, so it can
 * be logged without leaking recipients, OTPs, passwords or message content.
 */
export const SMTP_ERROR_CLASSES = [
  "auth_failed",
  "auth_required",
  "tls_failed",
  "connection_failed",
  "timeout",
  "dns_failed",
  "recipient_rejected",
  "provider_quota",
  "temporary_failure",
  "message_rejected",
  "unknown",
] as const;
export type SmtpErrorClass = (typeof SMTP_ERROR_CLASSES)[number];

type ErrorLike = {
  code?: unknown;
  responseCode?: unknown;
  response?: unknown;
};

const NETWORK_CODES = new Set(["ECONNECTION", "ECONNREFUSED", "ECONNRESET", "ESOCKET", "EPIPE", "EHOSTUNREACH", "ENETUNREACH"]);
const TIMEOUT_CODES = new Set(["ETIMEDOUT", "ETIMEOUT"]);
const DNS_CODES = new Set(["EDNS", "ENOTFOUND", "EAI_AGAIN"]);
const TLS_CODES = new Set(["ETLS", "ESTARTTLS", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "ERR_SSL_WRONG_VERSION_NUMBER"]);

/** Extracts only the enhanced status code (digit.digit.digit) from a server response. */
function enhancedStatus(response: unknown): string | null {
  if (typeof response !== "string") {
    return null;
  }
  const match = response.match(/\b([245])\.(\d{1,3})\.(\d{1,3})\b/);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

export function classifySmtpError(error: unknown): SmtpErrorClass {
  if (typeof error !== "object" || error === null) {
    return "unknown";
  }
  const e = error as ErrorLike;
  const code = typeof e.code === "string" ? e.code.toUpperCase() : "";
  const responseCode = typeof e.responseCode === "number" ? e.responseCode : null;
  const enhanced = enhancedStatus(e.response);

  if (code === "EAUTH" || responseCode === 535 || responseCode === 534) {
    return "auth_failed";
  }
  if (responseCode === 530) {
    return "auth_required";
  }
  if (TLS_CODES.has(code) || code.startsWith("ERR_SSL") || code.startsWith("ERR_TLS")) {
    return "tls_failed";
  }
  if (TIMEOUT_CODES.has(code)) {
    return "timeout";
  }
  if (DNS_CODES.has(code)) {
    return "dns_failed";
  }
  if (NETWORK_CODES.has(code)) {
    return "connection_failed";
  }
  if (enhanced === "5.4.5" || (enhanced?.startsWith("4.2.") && responseCode === 452)) {
    return "provider_quota";
  }
  if (responseCode !== null && responseCode >= 400 && responseCode < 500) {
    return "temporary_failure";
  }
  if (code === "EENVELOPE" || responseCode === 550 || responseCode === 551 || responseCode === 553 || (enhanced?.startsWith("5.1.") ?? false)) {
    return "recipient_rejected";
  }
  if (code === "EMESSAGE" || (responseCode !== null && responseCode >= 500 && responseCode < 600)) {
    return "message_rejected";
  }
  return "unknown";
}
