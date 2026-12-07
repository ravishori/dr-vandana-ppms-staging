"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  createAccountAction,
  resetAccountPasswordAction,
  setAccountStatusAction,
  setRolePermissionAction,
  updateErrorStatusAction,
  updateSettingAction,
  type ManageResult,
} from "@/app/internal-auth/manage-actions";
import { buttonClass, fieldClass } from "@/components/internal/InternalShell";
import type { PortalId } from "@/lib/internal/portals";

function Notice({ result }: { result: ManageResult | null }) {
  if (!result) return null;
  return (
    <div
      role={result.ok ? "status" : "alert"}
      aria-live="polite"
      className="mt-3 text-sm"
      data-state={result.ok ? "ok" : "error"}
    >
      <p>{result.message}</p>
      {result.temporaryPassword ? (
        <p className="mt-2">
          Temporary password (shown once):{" "}
          <code
            className="font-mono break-all"
            data-testid="temporary-password"
          >
            {result.temporaryPassword}
          </code>
        </p>
      ) : null}
    </div>
  );
}

export function CreateAccountForm({
  portal,
  roles,
}: {
  portal: PortalId;
  roles: ("ADMIN" | "STAFF")[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ManageResult | null>(null);
  return (
    <form
      aria-label="Create account"
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const form = event.currentTarget;
        const data = new FormData(form);
        start(async () => {
          const outcome = await createAccountAction(portal, {
            role: String(data.get("role") ?? ""),
            email: String(data.get("email") ?? ""),
            displayName: String(data.get("displayName") ?? ""),
          });
          setResult(outcome);
          if (outcome.ok) {
            form.reset();
            router.refresh();
          }
        });
      }}
    >
      <div>
        <label htmlFor="ca-name" className="text-sm font-medium">
          Name
        </label>
        <input
          id="ca-name"
          name="displayName"
          required
          minLength={2}
          maxLength={100}
          className={fieldClass}
        />
      </div>
      <div>
        <label htmlFor="ca-email" className="text-sm font-medium">
          Email
        </label>
        <input
          id="ca-email"
          name="email"
          type="email"
          required
          maxLength={200}
          autoComplete="off"
          className={fieldClass}
        />
      </div>
      <div>
        <label htmlFor="ca-role" className="text-sm font-medium">
          Role
        </label>
        <select
          id="ca-role"
          name="role"
          className={fieldClass}
          defaultValue={roles[0]}
        >
          {roles.map((role) => (
            <option key={role} value={role}>
              {role}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-end">
        <button type="submit" className={buttonClass} disabled={pending}>
          {pending ? "Creating…" : "Create account"}
        </button>
      </div>
      <div className="sm:col-span-2">
        <Notice result={result} />
      </div>
    </form>
  );
}

export function AccountRowActions({
  portal,
  userId,
  status,
  email,
}: {
  portal: PortalId;
  userId: string;
  status: string;
  email: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ManageResult | null>(null);
  const run = (task: () => Promise<ManageResult>) =>
    start(async () => {
      const outcome = await task();
      setResult(outcome);
      if (outcome.ok) router.refresh();
    });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === "SUSPENDED" ? (
        <button
          type="button"
          disabled={pending}
          className="border-brand-muted/40 rounded border px-2 py-1 text-xs"
          onClick={() =>
            run(() => setAccountStatusAction(portal, userId, "ACTIVE"))
          }
        >
          Reactivate<span className="sr-only"> {email}</span>
        </button>
      ) : (
        <button
          type="button"
          disabled={pending}
          className="border-brand-muted/40 rounded border px-2 py-1 text-xs"
          onClick={() =>
            run(() => setAccountStatusAction(portal, userId, "SUSPENDED"))
          }
        >
          Suspend<span className="sr-only"> {email}</span>
        </button>
      )}
      <button
        type="button"
        disabled={pending}
        className="border-brand-muted/40 rounded border px-2 py-1 text-xs"
        onClick={() => run(() => resetAccountPasswordAction(portal, userId))}
      >
        Reset password<span className="sr-only"> {email}</span>
      </button>
      <Notice result={result} />
    </div>
  );
}

export function ErrorStatusForm({
  portal,
  id,
  status,
  note,
}: {
  portal: PortalId;
  id: string;
  status: string;
  note: string | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ManageResult | null>(null);
  return (
    <form
      aria-label="Update resolution"
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const data = new FormData(event.currentTarget);
        start(async () => {
          const outcome = await updateErrorStatusAction(portal, {
            id,
            status: String(data.get("status") ?? ""),
            note: String(data.get("note") ?? ""),
          });
          setResult(outcome);
          if (outcome.ok) router.refresh();
        });
      }}
    >
      <div>
        <label htmlFor="er-status" className="text-sm font-medium">
          Status
        </label>
        <select
          id="er-status"
          name="status"
          defaultValue={status}
          className={fieldClass}
        >
          {["OPEN", "ACKNOWLEDGED", "RESOLVED", "IGNORED"].map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="er-note" className="text-sm font-medium">
          Resolution note (do not include personal details)
        </label>
        <textarea
          id="er-note"
          name="note"
          rows={3}
          maxLength={500}
          defaultValue={note ?? ""}
          className={fieldClass}
        />
      </div>
      <button type="submit" className={buttonClass} disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </button>
      <Notice result={result} />
    </form>
  );
}

export function PermissionToggle({
  portal,
  role,
  permission,
  granted,
}: {
  portal: PortalId;
  role: string;
  permission: string;
  granted: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ManageResult | null>(null);
  return (
    <span>
      <input
        type="checkbox"
        aria-label={`${role} may ${permission}`}
        checked={granted}
        disabled={pending}
        onChange={(event) => {
          const next = event.currentTarget.checked;
          start(async () => {
            const outcome = await setRolePermissionAction(portal, {
              role,
              permission,
              granted: next,
            });
            setResult(outcome);
            router.refresh();
          });
        }}
      />
      {result && !result.ok ? (
        <span role="alert" className="ml-2 text-xs">
          {result.message}
        </span>
      ) : null}
    </span>
  );
}

export function SettingForm({
  portal,
  settingKey,
  label,
  value,
  min,
  max,
}: {
  portal: PortalId;
  settingKey: string;
  label: string;
  value: number;
  min: number;
  max: number;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ManageResult | null>(null);
  return (
    <form
      aria-label={label}
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const data = new FormData(event.currentTarget);
        start(async () => {
          const outcome = await updateSettingAction(portal, {
            key: settingKey,
            value: String(data.get("value") ?? ""),
          });
          setResult(outcome);
          if (outcome.ok) router.refresh();
        });
      }}
    >
      <div>
        <label htmlFor={`s-${settingKey}`} className="text-sm font-medium">
          {label} ({min} to {max})
        </label>
        <input
          id={`s-${settingKey}`}
          name="value"
          inputMode="numeric"
          defaultValue={value}
          className={fieldClass}
        />
      </div>
      <button type="submit" className={buttonClass} disabled={pending}>
        Save
      </button>
      <Notice result={result} />
    </form>
  );
}
