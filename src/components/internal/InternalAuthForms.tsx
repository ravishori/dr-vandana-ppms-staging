"use client";

import { useState, useTransition } from "react";

import {
  internalChangePasswordAction,
  internalConfirmMfaEnrollmentAction,
  internalLoginAction,
  internalStartMfaEnrollmentAction,
  internalVerifyMfaAction,
  internalLogoutAction,
  type InternalAuthResult,
} from "@/app/internal-auth/actions";
import {
  AppointmentField,
  appointmentControlClassName,
} from "@/components/appointment/AppointmentField";
import {
  IdentityShell,
  identityButtonClassName,
} from "@/components/identity/IdentityShell";
import { PORTALS, type PortalId } from "@/lib/internal/portals";

function Status({ value }: { value: string | null }) {
  return value ? (
    <p className="text-sm" role="alert" data-state="error">
      {value}
    </p>
  ) : null;
}

export function InternalLoginForm({ portal }: { portal: PortalId }) {
  const config = PORTALS[portal];
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <IdentityShell kicker={config.kicker} title={config.title}>
      <p>
        Authorised{" "}
        {config.role === "SUPER_ADMIN"
          ? "super administrators"
          : config.role === "ADMIN"
            ? "administrators"
            : "staff"}{" "}
        only. Accounts are created by an administrator; there is no
        registration. 2-step verification is required.
      </p>
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          const form = new FormData(event.currentTarget);
          startTransition(async () => {
            const result = await internalLoginAction(portal, {
              email: String(form.get("email") ?? ""),
              password: String(form.get("password") ?? ""),
            });
            if (result && !result.ok) setMessage(result.message);
          });
        }}
      >
        <Status value={message} />
        <AppointmentField id={`${portal}-email`} label="Email" required>
          <input
            id={`${portal}-email`}
            name="email"
            type="email"
            autoComplete="username"
            required
            className={appointmentControlClassName}
          />
        </AppointmentField>
        <AppointmentField id={`${portal}-password`} label="Password" required>
          <input
            id={`${portal}-password`}
            name="password"
            type="password"
            autoComplete="current-password"
            required
            className={appointmentControlClassName}
          />
        </AppointmentField>
        <button
          type="submit"
          disabled={pending}
          className={identityButtonClassName}
        >
          {pending ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </IdentityShell>
  );
}

export function InternalMfaForm({
  portal,
  enroll,
}: {
  portal: PortalId;
  enroll: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(
    null,
  );
  const [codes, setCodes] = useState<string[] | null>(null);
  const [recovery, setRecovery] = useState(false);
  const run = (
    task: () => Promise<InternalAuthResult | void>,
    after?: (result: Extract<InternalAuthResult, { ok: true }>) => void,
  ) =>
    startTransition(async () => {
      const result = await task();
      if (result && !result.ok) setMessage(result.message);
      else if (result && result.ok) {
        setMessage(null);
        after?.(result);
      }
    });
  return (
    <IdentityShell
      kicker="2-step verification"
      title={enroll ? "Set up 2-step verification" : "Verify your sign-in"}
    >
      <Status value={message} />
      {enroll && !setup && !codes ? (
        <button
          type="button"
          disabled={pending}
          className={identityButtonClassName}
          onClick={() =>
            run(
              () => internalStartMfaEnrollmentAction(portal),
              (r) =>
                r.secretBase32 &&
                r.otpauthUri &&
                setSetup({ secret: r.secretBase32, uri: r.otpauthUri }),
            )
          }
        >
          Start setup
        </button>
      ) : null}
      {setup && !codes ? (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            run(
              () =>
                internalConfirmMfaEnrollmentAction(
                  portal,
                  String(form.get("code") ?? ""),
                ),
              (r) => setCodes(r.recoveryCodes ?? []),
            );
          }}
        >
          <p className="text-sm">
            Add this key in your authenticator app (time-based, 6 digits), then
            enter the code it shows.
          </p>
          <p className="font-mono text-sm break-all" data-testid="mfa-secret">
            {setup.secret}
          </p>
          <AppointmentField id="mfa-code" label="Code" required>
            <input
              id="mfa-code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              className={appointmentControlClassName}
            />
          </AppointmentField>
          <button
            type="submit"
            disabled={pending}
            className={identityButtonClassName}
          >
            Confirm
          </button>
        </form>
      ) : null}
      {codes ? (
        <div className="space-y-3">
          <p className="text-sm">
            Save these recovery codes now. They will not be shown again.
          </p>
          <ul className="font-mono text-sm">
            {codes.map((code) => (
              <li key={code}>{code}</li>
            ))}
          </ul>
          <a className="underline" href={PORTALS[portal].base + "/mfa"}>
            Continue to verification
          </a>
        </div>
      ) : null}
      {!enroll || codes ? (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending) return;
            const form = new FormData(event.currentTarget);
            run(() =>
              internalVerifyMfaAction(portal, {
                code: String(form.get("code") ?? ""),
                recovery,
              }),
            );
          }}
        >
          <AppointmentField
            id="verify-code"
            label={
              recovery ? "Recovery code" : "Code from your authenticator app"
            }
            required
          >
            <input
              id="verify-code"
              name="code"
              autoComplete="one-time-code"
              required
              className={appointmentControlClassName}
            />
          </AppointmentField>
          <button
            type="submit"
            disabled={pending}
            className={identityButtonClassName}
          >
            Verify
          </button>
          <button
            type="button"
            className="ml-4 text-sm underline"
            onClick={() => setRecovery(!recovery)}
          >
            {recovery ? "Use authenticator code" : "Use a recovery code"}
          </button>
        </form>
      ) : null}
      <form action={() => internalLogoutAction(portal)} className="mt-6">
        <button type="submit" className="text-sm underline">
          Cancel and sign out
        </button>
      </form>
    </IdentityShell>
  );
}

export function InternalChangePasswordForm({ portal }: { portal: PortalId }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <IdentityShell kicker="Account security" title="Choose a new password">
      <p>You must change the temporary password before continuing.</p>
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          const form = new FormData(event.currentTarget);
          startTransition(async () => {
            const result = await internalChangePasswordAction(portal, {
              currentPassword: String(form.get("currentPassword") ?? ""),
              newPassword: String(form.get("newPassword") ?? ""),
              newPasswordConfirm: String(form.get("newPasswordConfirm") ?? ""),
            });
            if (result && !result.ok) setMessage(result.message);
          });
        }}
      >
        <Status value={message} />
        {(
          ["currentPassword", "newPassword", "newPasswordConfirm"] as const
        ).map((name) => (
          <AppointmentField
            key={name}
            id={`pw-${name}`}
            label={
              name === "currentPassword"
                ? "Current (temporary) password"
                : name === "newPassword"
                  ? "New password"
                  : "Repeat new password"
            }
            required
          >
            <input
              id={`pw-${name}`}
              name={name}
              type="password"
              autoComplete={
                name === "currentPassword" ? "current-password" : "new-password"
              }
              required
              className={appointmentControlClassName}
            />
          </AppointmentField>
        ))}
        <button
          type="submit"
          disabled={pending}
          className={identityButtonClassName}
        >
          Change password
        </button>
      </form>
    </IdentityShell>
  );
}
