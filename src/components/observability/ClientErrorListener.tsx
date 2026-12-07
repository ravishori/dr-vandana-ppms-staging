"use client";

import { useEffect } from "react";

import { describeClientError, shouldReportClientError, type ClientErrorKind } from "@/lib/observability/client-error-capture";
import { reportClientError } from "@/lib/observability/report-client-error";

/** Captures uncaught browser errors and unhandled promise rejections and reports them (minimal metadata only). */
export function ClientErrorListener() {
  useEffect(() => {
    let reported = 0;
    const report = (kind: ClientErrorKind, rawMessage: string | undefined) => {
      if (!shouldReportClientError(rawMessage, reported)) return;
      reported += 1;
      const { message, operation } = describeClientError(kind);
      void reportClientError({ message, operation });
    };
    const onError = (event: ErrorEvent) => report("window.onerror", event.message);
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason as unknown;
      report("unhandledrejection", reason instanceof Error ? reason.message : typeof reason === "string" ? reason : undefined);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
  return null;
}
