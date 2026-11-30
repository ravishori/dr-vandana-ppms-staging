"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { runNotificationsNowAction } from "@/app/psychologist/practice/notifications/actions";
import { buttonClass } from "@/components/practice/availability/ActionForm";

export function RunNotificationsButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="space-y-2">
      <button
        type="button"
        className={buttonClass}
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await runNotificationsNowAction();
            setMessage({ ok: result.ok, text: result.message });
            if (result.ok) router.refresh();
          })
        }
      >
        {pending ? "Sending…" : "Send due messages now"}
      </button>
      {message ? (
        <p role={message.ok ? "status" : "alert"} aria-live="polite" className="text-sm" data-state={message.ok ? "ok" : "error"}>
          {message.ok ? "✓ " : ""}
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
