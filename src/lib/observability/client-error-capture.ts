/**
 * Pure helpers for browser error capture (unit-testable without a DOM). Reports are minimal on purpose: a fixed generic message,
 * the page path (no query), and an operation label. Error messages from the page are NOT sent, because they can contain what a
 * user typed. The server adds the sanitised stack and everything else it knows.
 */
export const MAX_CLIENT_REPORTS_PER_PAGE = 5;

const IGNORED = [/ResizeObserver loop/i, /Script error\.?$/i, /Loading chunk .* failed/i, /Non-Error promise rejection captured/i];

export function shouldReportClientError(message: string | undefined, alreadyReported: number): boolean {
  if (alreadyReported >= MAX_CLIENT_REPORTS_PER_PAGE) return false;
  return !IGNORED.some((pattern) => pattern.test(message ?? ""));
}

export type ClientErrorKind = "window.onerror" | "unhandledrejection";

export function describeClientError(kind: ClientErrorKind): { message: string; operation: string } {
  return kind === "unhandledrejection"
    ? { message: "An unhandled promise rejection occurred in the browser.", operation: "unhandledrejection" }
    : { message: "A JavaScript error occurred in the browser.", operation: "window.onerror" };
}

export function createClientCorrelationId(): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replaceAll("-", "").slice(0, 16) : Math.random().toString(16).slice(2, 18);
  return `CLI-${random}`;
}
