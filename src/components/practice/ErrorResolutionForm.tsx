"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { updateErrorAction } from "@/app/psychologist/practice/errors/actions";
import { buttonClass, controlClass } from "@/components/practice/availability/ActionForm";

const STATUSES = [
  ["OPEN", "Open"],
  ["ACKNOWLEDGED", "Acknowledged"],
  ["RESOLVED", "Resolved"],
  ["IGNORED", "Ignored"],
] as const;

export function ErrorResolutionForm({ id, status, note }: { id: string; status: string; note: string | null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      aria-label="Update resolution"
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const form = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await updateErrorAction({ id, status: String(form.get("status") ?? ""), note: String(form.get("note") ?? "") });
          setMessage({ ok: result.ok, text: result.message });
          if (result.ok) router.refresh();
        });
      }}
    >
      <div>
        <label htmlFor="status" className="text-sm font-medium">
          Status
        </label>
        <select id="status" name="status" defaultValue={status} className={controlClass}>
          {STATUSES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="note" className="text-sm font-medium">
          Resolution note (do not include personal details)
        </label>
        <textarea id="note" name="note" rows={3} maxLength={500} defaultValue={note ?? ""} className={controlClass} />
      </div>
      <button type="submit" className={buttonClass} disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </button>
      {message ? (
        <p role={message.ok ? "status" : "alert"} aria-live="polite" className="text-sm" data-state={message.ok ? "ok" : "error"}>
          {message.ok ? "✓ " : ""}
          {message.text}
        </p>
      ) : null}
    </form>
  );
}
