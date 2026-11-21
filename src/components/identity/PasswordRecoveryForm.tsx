"use client";

import { useState, useTransition } from "react";

import {
  completeRecoveryAction,
  requestRecoveryOtpAction,
  verifyRecoveryOtpAction,
} from "@/app/account-recovery/actions";
import {
  AppointmentField,
  appointmentControlClassName,
} from "@/components/appointment/AppointmentField";
import {
  IdentityShell,
  identityButtonClassName,
} from "@/components/identity/IdentityShell";

type Step = "email" | "code" | "password" | "done";

/**
 * Forgot / reset password for patients and psychologists: email, emailed one-time code,
 * then a new password. The role only selects the sign-in link; the server decides the account.
 */
export function PasswordRecoveryForm({ loginHref }: { role: "PATIENT" | "PSYCHOLOGIST"; loginHref: string }) {
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <IdentityShell kicker="Account recovery" title="Reset your password">
      {message ? (
        <p className="text-sm" role="status">
          {message}
        </p>
      ) : null}

      {step === "email" ? (
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            const value = String(new FormData(event.currentTarget).get("email") ?? "");
            startTransition(async () => {
              const result = await requestRecoveryOtpAction(value);
              setMessage(result.message);
              if (result.ok) {
                setEmail(value);
                setStep("code");
              }
            });
          }}
        >
          <p>Enter your registered email address. If it matches an account, we will email a one-time code.</p>
          <AppointmentField id="recovery-email" label="Email" required>
            <input
              id="recovery-email"
              name="email"
              type="email"
              autoComplete="username"
              required
              className={appointmentControlClassName}
            />
          </AppointmentField>
          <button type="submit" disabled={pending} className={identityButtonClassName}>
            {pending ? "Sending…" : "Send code"}
          </button>
        </form>
      ) : null}

      {step === "code" ? (
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            const code = String(new FormData(event.currentTarget).get("code") ?? "");
            startTransition(async () => {
              const result = await verifyRecoveryOtpAction({ email, code });
              setMessage(result.message);
              if (result.ok && result.resetToken) {
                setToken(result.resetToken);
                setStep("password");
              }
            });
          }}
        >
          <p>Enter the 6-digit code we emailed to {email}. It expires after a few minutes and works once.</p>
          <AppointmentField id="recovery-code" label="Code" required>
            <input
              id="recovery-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              className={appointmentControlClassName}
            />
          </AppointmentField>
          <button type="submit" disabled={pending} className={identityButtonClassName}>
            {pending ? "Checking…" : "Verify code"}
          </button>
          <button
            type="button"
            disabled={pending}
            className="underline text-sm"
            onClick={() =>
              startTransition(async () => {
                const result = await requestRecoveryOtpAction(email);
                setMessage(result.message);
              })
            }
          >
            Send a new code
          </button>
        </form>
      ) : null}

      {step === "password" ? (
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            startTransition(async () => {
              const result = await completeRecoveryAction({
                token,
                password: String(form.get("password") ?? ""),
                passwordConfirm: String(form.get("passwordConfirm") ?? ""),
              });
              setMessage(result.message);
              if (result.ok) {
                setToken("");
                setStep("done");
              }
            });
          }}
        >
          {/* Hidden username lets password managers save the new password against the right account. */}
          <input type="text" name="username" value={email} autoComplete="username" readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />
          <AppointmentField id="recovery-password" label="New password" required>
            <input
              id="recovery-password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              className={appointmentControlClassName}
            />
          </AppointmentField>
          <AppointmentField id="recovery-password-confirm" label="Confirm new password" required>
            <input
              id="recovery-password-confirm"
              name="passwordConfirm"
              type="password"
              autoComplete="new-password"
              required
              className={appointmentControlClassName}
            />
          </AppointmentField>
          <button type="submit" disabled={pending} className={identityButtonClassName}>
            {pending ? "Saving…" : "Set new password"}
          </button>
        </form>
      ) : null}

      {step === "done" ? (
        <p>
          <a className="underline" href={loginHref}>
            Sign in
          </a>
        </p>
      ) : (
        <p className="text-sm">
          <a className="underline" href={loginHref}>
            Back to sign in
          </a>
        </p>
      )}
    </IdentityShell>
  );
}
