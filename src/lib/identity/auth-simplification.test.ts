import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import {
  assertRuntimeEnvironmentSafe,
  isMfaRequiredForRole,
  runtimeEnvironmentProblems,
} from "@/config/runtime-environment";
import { authorizationService } from "@/lib/identity/authorization";
import { loginWithPassword } from "@/lib/identity/authentication";
import {
  PATIENT_SESSION_COOKIE,
  PRACTICE_SESSION_COOKIE,
  SAFE_MESSAGES,
} from "@/lib/identity/constants";
import { sessionCookieNameFor } from "@/lib/identity/cookies";
import { confirmFreshPassword } from "@/lib/identity/fresh-password";
import {
  requestPasswordResetEmailOtp,
  resetPasswordWithToken,
  verifyPasswordResetEmailOtp,
} from "@/lib/identity/password-reset";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { IDENTITY_RATE_LIMITS } from "@/lib/identity/rate-limit";
import { registerPatient } from "@/lib/identity/registration";
import {
  passwordResetTokens,
  phoneVerifications,
  sessions,
} from "@/lib/identity/schema";
import { readSession } from "@/lib/identity/sessions";
import {
  createIdentityTestWorld,
  extractTokenFromLastEmail,
  type IdentityTestWorld,
} from "@/lib/identity/test-harness";
import {
  requestPhoneOtpForPendingUser,
  verifyEmailToken,
  verifyPhoneOtpAndActivate,
} from "@/lib/identity/verification";
import { generateTestPassword } from "@/lib/testing/credentials";

const PASSWORD = generateTestPassword("auth-simplification");
const NEW_PASSWORD = "another-strong-pass-9";
const PSY_EMAIL = "psy-auth@example.test";
const PATIENT_EMAIL = "patient-auth@example.invalid";
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("authentication simplification (email and password, no routine MFA)", () => {
  const worlds: IdentityTestWorld[] = [];
  afterEach(async () => {
    while (worlds.length) {
      await worlds.pop()?.close();
    }
  });

  async function world() {
    const w = await createIdentityTestWorld();
    worlds.push(w);
    return w;
  }

  async function psychologist(w: IdentityTestWorld) {
    const provisioned = await provisionPrivilegedUser(w.ctx, {
      role: "PSYCHOLOGIST",
      email: PSY_EMAIL,
      password: PASSWORD,
      displayName: "Synthetic Psychologist",
      mobile: "9876500001",
    });
    assert.equal(provisioned.ok, true);
    if (!provisioned.ok) throw new Error("provision failed");
    return provisioned;
  }

  async function patient(w: IdentityTestWorld) {
    const registered = await registerPatient(w.ctx, {
      displayName: "Synthetic Patient",
      email: PATIENT_EMAIL,
      mobile: "9876500002",
      password: PASSWORD,
      passwordConfirm: PASSWORD,
      acceptedTerms: true,
      ip: "203.0.113.10",
    });
    assert.equal(registered.ok, true);
    const token = extractTokenFromLastEmail(w.email, "verify");
    assert.ok(token);
    assert.equal((await verifyEmailToken(w.ctx, token)).ok, true);
    await requestPhoneOtpForPendingUser(w.ctx, { email: PATIENT_EMAIL, ip: "203.0.113.10" });
    const code = w.otpProvider.peekLastCode("+919876500002");
    assert.ok(code);
    const activated = await verifyPhoneOtpAndActivate(w.ctx, { email: PATIENT_EMAIL, code, ip: "203.0.113.10" });
    assert.equal(activated.ok, true);
  }

  const login = (w: IdentityTestWorld, input: Parameters<typeof loginWithPassword>[1]) =>
    loginWithPassword(w.ctx, input);

  describe("login", () => {
    it("psychologist signs in with email and password: no MFA, session usable at once", async () => {
      const w = await world();
      await psychologist(w);
      const result = await login(w, { email: PSY_EMAIL, password: PASSWORD, ip: "203.0.113.1", expectedRole: "PSYCHOLOGIST" });
      assert.equal(result.ok, true);
      if (!result.ok) return;
      assert.equal(result.mfaRequired, false);
      assert.equal(result.remembered, false);
      const session = await readSession(w.ctx, result.token);
      assert.equal(session?.mfaCompleted, true);
    });

    it("patient signs in independently with email and password: no MFA, no login OTP", async () => {
      const w = await world();
      await patient(w);
      const codesBefore = w.otpProvider.peekLastCode(PATIENT_EMAIL);
      const result = await login(w, { email: PATIENT_EMAIL, password: PASSWORD, ip: "203.0.113.2", expectedRole: "PATIENT" });
      assert.equal(result.ok, true);
      if (!result.ok) return;
      assert.equal(result.mfaRequired, false);
      assert.equal(w.otpProvider.peekLastCode(PATIENT_EMAIL), codesBefore);
    });

    it("the role comes from the database: each account only opens its own portal", async () => {
      const w = await world();
      await psychologist(w);
      await patient(w);
      const asPatientPortal = await login(w, { email: PSY_EMAIL, password: PASSWORD, ip: "203.0.113.3", expectedRole: "PATIENT" });
      const asPracticePortal = await login(w, { email: PATIENT_EMAIL, password: PASSWORD, ip: "203.0.113.4", expectedRole: "PSYCHOLOGIST" });
      assert.equal(asPatientPortal.ok, false);
      assert.equal(asPracticePortal.ok, false);
      for (const r of [asPatientPortal, asPracticePortal]) {
        if (!r.ok) assert.equal(r.message, SAFE_MESSAGES.genericAuthFailure);
      }
    });

    it("rejects bad credentials with one generic message, then rate limits the account", async () => {
      const w = await world();
      await psychologist(w);
      const wrong = await login(w, { email: PSY_EMAIL, password: "not-the-password", ip: "203.0.113.5" });
      const unknown = await login(w, { email: "nobody@example.test", password: "not-the-password", ip: "203.0.113.5" });
      assert.equal(wrong.ok, false);
      assert.equal(unknown.ok, false);
      if (!wrong.ok && !unknown.ok) assert.equal(wrong.message, unknown.message);
      let limited = false;
      for (let i = 0; i < IDENTITY_RATE_LIMITS.loginAccount.max + 2; i += 1) {
        const r = await login(w, { email: PSY_EMAIL, password: "still-wrong", ip: `198.51.100.${i}` });
        if (!r.ok && r.code === "RATE_LIMITED") limited = true;
      }
      assert.equal(limited, true);
    });
  });

  describe("Remember Me and session expiry", () => {
    it("uses different standard and Remember Me policies for psychologists and patients", async () => {
      const w = await world();
      const psy = await psychologist(w);
      await patient(w);
      const now = w.ctx.now().getTime();
      const cases: [string, string, "PSYCHOLOGIST" | "PATIENT", boolean, number, number][] = [
        [PSY_EMAIL, "203.0.113.11", "PSYCHOLOGIST", false, 30 * MIN, 8 * HOUR],
        [PSY_EMAIL, "203.0.113.12", "PSYCHOLOGIST", true, 8 * HOUR, 24 * HOUR],
        [PATIENT_EMAIL, "203.0.113.13", "PATIENT", false, 12 * HOUR, 24 * HOUR],
        [PATIENT_EMAIL, "203.0.113.14", "PATIENT", true, 7 * DAY, 30 * DAY],
      ];
      void psy;
      for (const [email, ip, role, rememberMe, idle, absolute] of cases) {
        const r = await login(w, { email, password: PASSWORD, ip, expectedRole: role, rememberMe });
        assert.equal(r.ok, true, `${role} remember=${rememberMe}`);
        if (!r.ok) continue;
        assert.equal(r.remembered, rememberMe);
        assert.equal(r.expiresAt.getTime() - now, idle, `${role} idle`);
        assert.equal(r.absoluteExpiresAt.getTime() - now, absolute, `${role} absolute`);
      }
    });

    const COMBOS: [string, string, "PSYCHOLOGIST" | "PATIENT", boolean, number, number][] = [
      ["psychologist standard", PSY_EMAIL, "PSYCHOLOGIST", false, 30 * MIN, 8 * HOUR],
      ["psychologist remember", PSY_EMAIL, "PSYCHOLOGIST", true, 8 * HOUR, 24 * HOUR],
      ["patient standard", PATIENT_EMAIL, "PATIENT", false, 12 * HOUR, 24 * HOUR],
      ["patient remember", PATIENT_EMAIL, "PATIENT", true, 7 * DAY, 30 * DAY],
    ];

    for (const [name, email, role, rememberMe, idle, absolute] of COMBOS) {
      it(`${name}: idle expiry (${idle / MIN} min) is enforced server-side`, async () => {
        const w = await world();
        await psychologist(w);
        await patient(w);
        const r = await login(w, { email, password: PASSWORD, ip: "203.0.113.50", expectedRole: role, rememberMe });
        assert.ok(r.ok);
        if (!r.ok) return;
        w.advanceMs(idle - MIN);
        assert.ok(await readSession(w.ctx, r.token), "alive just inside the idle window");
        w.advanceMs(idle + MIN);
        assert.equal(await readSession(w.ctx, r.token), null, "expired after a full idle period without activity");
      });

      it(`${name}: absolute expiry (${absolute / HOUR} h) holds even with continuous activity`, async () => {
        const w = await world();
        await psychologist(w);
        await patient(w);
        const r = await login(w, { email, password: PASSWORD, ip: "203.0.113.51", expectedRole: role, rememberMe });
        assert.ok(r.ok);
        if (!r.ok) return;
        const step = idle - MIN;
        let elapsed = 0;
        while (elapsed + step < absolute - MIN) {
          w.advanceMs(step);
          elapsed += step;
          assert.ok(await readSession(w.ctx, r.token), `active at ${elapsed / MIN} min`);
        }
        w.advanceMs(absolute - MIN - elapsed);
        assert.ok(await readSession(w.ctx, r.token), "alive one minute before the absolute limit");
        w.advanceMs(2 * MIN);
        assert.equal(await readSession(w.ctx, r.token), null, "dead after the absolute limit despite activity");
      });
    }

    it("rotates the session: signing in revokes the session the browser already held", async () => {
      const w = await world();
      await psychologist(w);
      const first = await login(w, { email: PSY_EMAIL, password: PASSWORD, ip: "203.0.113.31", expectedRole: "PSYCHOLOGIST" });
      assert.ok(first.ok);
      if (!first.ok) return;
      const second = await login(w, {
        email: PSY_EMAIL,
        password: PASSWORD,
        ip: "203.0.113.32",
        expectedRole: "PSYCHOLOGIST",
        previousSessionToken: first.token,
      });
      assert.ok(second.ok);
      if (!second.ok) return;
      assert.notEqual(first.token, second.token);
      assert.equal(await readSession(w.ctx, first.token), null);
      assert.ok(await readSession(w.ctx, second.token));
    });

    it("never gives SUPER_ADMIN a Remember Me session", async () => {
      const w = await world();
      const admin = await provisionPrivilegedUser(w.ctx, {
        role: "SUPER_ADMIN",
        email: "admin-auth@example.test",
        password: PASSWORD,
        displayName: "Synthetic Admin",
      });
      assert.equal(admin.ok, true);
      const r = await login(w, { email: "admin-auth@example.test", password: PASSWORD, ip: "203.0.113.33", expectedRole: "SUPER_ADMIN", rememberMe: true });
      assert.ok(r.ok);
      if (r.ok) {
        assert.equal(r.remembered, false);
        assert.equal(r.mfaRequired, true);
      }
    });
  });

  describe("email OTP password recovery", () => {
    for (const kind of ["psychologist", "patient"] as const) {
      const email = kind === "psychologist" ? PSY_EMAIL : PATIENT_EMAIL;
      const role = kind === "psychologist" ? "PSYCHOLOGIST" : "PATIENT";
      const setup = async (w: IdentityTestWorld) => (kind === "psychologist" ? psychologist(w) : patient(w));

      it(`${kind}: full recovery, replay refused, sessions revoked, confirmation sent, login required`, async () => {
        const w = await world();
        await setup(w);
        const live = await login(w, { email, password: PASSWORD, ip: "203.0.113.41", expectedRole: role });
        assert.ok(live.ok);
        if (!live.ok) return;

        const requested = await requestPasswordResetEmailOtp(w.ctx, { email, ip: "203.0.113.42" });
        assert.equal(requested.ok, true);
        const code = w.otpProvider.peekLastCode(email);
        assert.match(code ?? "", /^\d{6}$/);

        // OTP is hashed at rest.
        const rows = await w.ctx.db.select().from(phoneVerifications).where(eq(phoneVerifications.purpose, "PASSWORD_RESET"));
        assert.ok(rows.length >= 1);
        for (const row of rows) assert.notEqual(row.otpHash, code);

        const wrong = await verifyPasswordResetEmailOtp(w.ctx, { email, code: "000000", ip: "203.0.113.43" });
        assert.equal(wrong.ok, false);
        const verified = await verifyPasswordResetEmailOtp(w.ctx, { email, code: code as string, ip: "203.0.113.43" });
        assert.equal(verified.ok, true);
        if (!verified.ok) return;
        const replay = await verifyPasswordResetEmailOtp(w.ctx, { email, code: code as string, ip: "203.0.113.43" });
        assert.equal(replay.ok, false, "single-use OTP");

        const mismatch = await resetPasswordWithToken(w.ctx, { token: verified.resetToken, password: NEW_PASSWORD, passwordConfirm: "different-pass-1" });
        assert.equal(mismatch.ok, false);
        const done = await resetPasswordWithToken(w.ctx, { token: verified.resetToken, password: NEW_PASSWORD, passwordConfirm: NEW_PASSWORD });
        assert.equal(done.ok, true);
        const tokenReplay = await resetPasswordWithToken(w.ctx, { token: verified.resetToken, password: "third-strong-pass-3", passwordConfirm: "third-strong-pass-3" });
        assert.equal(tokenReplay.ok, false, "single-use reset token");

        assert.equal(await readSession(w.ctx, live.token), null, "existing sessions revoked");
        const openTokens = await w.ctx.db.select().from(passwordResetTokens);
        assert.ok(openTokens.every((t) => t.usedAt !== null), "all reset tokens invalidated");
        const confirmation = w.email.messages.at(-1);
        assert.match(confirmation?.subject ?? "", /password was changed/i);
        assert.equal(confirmation?.to, email);
        assert.ok(!(confirmation?.text ?? "").includes(NEW_PASSWORD));

        assert.equal((await login(w, { email, password: PASSWORD, ip: "203.0.113.44", expectedRole: role })).ok, false);
        const fresh = await login(w, { email, password: NEW_PASSWORD, ip: "203.0.113.45", expectedRole: role });
        assert.equal(fresh.ok, true, "normal login after reset");
        const active = await w.ctx.db.select().from(sessions);
        assert.equal(active.filter((s) => s.revokedAt === null).length, 1, "reset itself created no session");
      });
    }

    it("answers identically for unknown, non-recoverable and known emails", async () => {
      const w = await world();
      await psychologist(w);
      await provisionPrivilegedUser(w.ctx, { role: "SUPER_ADMIN", email: "admin-rec@example.test", password: PASSWORD, displayName: "Admin" });
      const known = await requestPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, ip: "198.51.100.1" });
      const unknown = await requestPasswordResetEmailOtp(w.ctx, { email: "ghost@example.test", ip: "198.51.100.2" });
      const admin = await requestPasswordResetEmailOtp(w.ctx, { email: "admin-rec@example.test", ip: "198.51.100.3" });
      const malformed = await requestPasswordResetEmailOtp(w.ctx, { email: "not-an-email", ip: "198.51.100.4" });
      assert.deepEqual(unknown, known);
      assert.deepEqual(admin, known);
      assert.deepEqual(malformed, known);
      assert.equal(w.otpProvider.peekLastCode("ghost@example.test"), undefined);
      assert.equal(w.otpProvider.peekLastCode("admin-rec@example.test"), undefined);
      const verifyUnknown = await verifyPasswordResetEmailOtp(w.ctx, { email: "ghost@example.test", code: "123456", ip: "198.51.100.5" });
      const verifyKnownWrong = await verifyPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, code: "123456", ip: "198.51.100.6" });
      assert.deepEqual(verifyUnknown, verifyKnownWrong);
    });

    it("hides the resend cooldown (same answer) and rate limits requests per IP", async () => {
      const w = await world();
      await psychologist(w);
      const first = await requestPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, ip: "198.51.100.10" });
      const firstCode = w.otpProvider.peekLastCode(PSY_EMAIL);
      const second = await requestPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, ip: "198.51.100.11" });
      assert.deepEqual(second, first, "cooldown is not revealed");
      assert.equal(w.otpProvider.peekLastCode(PSY_EMAIL), firstCode, "no second code inside the cooldown");
      w.advanceMs(61 * 1000);
      await requestPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, ip: "198.51.100.12" });
      assert.notEqual(w.otpProvider.peekLastCode(PSY_EMAIL), firstCode, "resend after cooldown issues a new code");

      let limited = false;
      for (let i = 0; i < IDENTITY_RATE_LIMITS.passwordResetIp.max + 2; i += 1) {
        const r = await requestPasswordResetEmailOtp(w.ctx, { email: `bulk${i}@example.test`, ip: "198.51.100.99" });
        if (!r.ok) limited = true;
      }
      assert.equal(limited, true);
    });

    it("a new code invalidates the previous one", async () => {
      const w = await world();
      await psychologist(w);
      await requestPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, ip: "198.51.100.20" });
      const oldCode = w.otpProvider.peekLastCode(PSY_EMAIL) as string;
      w.advanceMs(61 * 1000);
      await requestPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, ip: "198.51.100.21" });
      const newCode = w.otpProvider.peekLastCode(PSY_EMAIL) as string;
      assert.notEqual(oldCode, newCode);
      assert.equal((await verifyPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, code: oldCode, ip: "198.51.100.22" })).ok, false);
      assert.equal((await verifyPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, code: newCode, ip: "198.51.100.22" })).ok, true);
    });

    it("expires the OTP and limits incorrect attempts", async () => {
      const w = await world();
      await psychologist(w);
      await requestPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, ip: "198.51.100.30" });
      const code = w.otpProvider.peekLastCode(PSY_EMAIL) as string;
      w.advanceMs(6 * MIN);
      assert.equal((await verifyPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, code, ip: "198.51.100.31" })).ok, false, "expired");

      w.advanceMs(HOUR);
      await requestPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, ip: "198.51.100.32" });
      const fresh = w.otpProvider.peekLastCode(PSY_EMAIL) as string;
      const guess = fresh === "111111" ? "222222" : "111111";
      for (let i = 0; i < w.ctx.config.otpMaxAttempts; i += 1) {
        const r = await verifyPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, code: guess, ip: `198.51.100.${40 + i}` });
        assert.equal(r.ok, false);
      }
      assert.equal(
        (await verifyPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, code: fresh, ip: "198.51.100.60" })).ok,
        false,
        "correct code refused after the attempt limit",
      );
    });

    it("a reset token expires", async () => {
      const w = await world();
      await psychologist(w);
      await requestPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, ip: "198.51.100.70" });
      const code = w.otpProvider.peekLastCode(PSY_EMAIL) as string;
      const verified = await verifyPasswordResetEmailOtp(w.ctx, { email: PSY_EMAIL, code, ip: "198.51.100.71" });
      assert.ok(verified.ok);
      if (!verified.ok) return;
      w.advanceMs(2 * HOUR);
      const late = await resetPasswordWithToken(w.ctx, { token: verified.resetToken, password: NEW_PASSWORD, passwordConfirm: NEW_PASSWORD });
      assert.equal(late.ok, false);
    });
  });

  describe("psychologist sensitive operations", () => {
    it("require the current password, rate limited, without MFA", async () => {
      const w = await world();
      const psy = await psychologist(w);
      const wrong = await confirmFreshPassword(w.ctx, { userId: psy.userId, password: "nope", ip: "203.0.113.81", operation: "CHANGE_PASSWORD" });
      assert.equal(wrong.ok, false);
      const empty = await confirmFreshPassword(w.ctx, { userId: psy.userId, password: "", ip: "203.0.113.81", operation: "CHANGE_PASSWORD" });
      assert.equal(empty.ok, false);
      const right = await confirmFreshPassword(w.ctx, { userId: psy.userId, password: PASSWORD, ip: "203.0.113.82", operation: "CHANGE_PASSWORD" });
      assert.equal(right.ok, true);
      let limited = false;
      for (let i = 0; i < IDENTITY_RATE_LIMITS.passwordChangeAccount.max + 2; i += 1) {
        const r = await confirmFreshPassword(w.ctx, { userId: psy.userId, password: "nope", ip: `198.51.100.${100 + i}`, operation: "CHANGE_PASSWORD" });
        if (!r.ok && r.message === SAFE_MESSAGES.rateLimited) limited = true;
      }
      assert.equal(limited, true);
    });
  });

  describe("isolation, MFA retirement and clinical lock", () => {
    it("patients and psychologists use different cookies", () => {
      assert.notEqual(PATIENT_SESSION_COOKIE, PRACTICE_SESSION_COOKIE);
      assert.equal(sessionCookieNameFor("patient"), PATIENT_SESSION_COOKIE);
      assert.equal(sessionCookieNameFor("practice"), PRACTICE_SESSION_COOKIE);
    });

    it("password_only is the default policy; the preserved MFA is re-activated by PSYCHOLOGIST_MFA_MODE=required", () => {
      assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", {}), false);
      assert.equal(isMfaRequiredForRole("PATIENT", {}), false);
      assert.equal(isMfaRequiredForRole("SUPER_ADMIN", {}), true);
      assert.equal(isMfaRequiredForRole("PSYCHOLOGIST", { PSYCHOLOGIST_MFA_MODE: "required" }), true);
      assert.equal(isMfaRequiredForRole("PATIENT", { PSYCHOLOGIST_MFA_MODE: "required" }), false);
      assert.doesNotThrow(() => assertRuntimeEnvironmentSafe({ PSYCHOLOGIST_MFA_MODE: "password_only" }));
      assert.throws(() => assertRuntimeEnvironmentSafe({ PSYCHOLOGIST_MFA_MODE: "off" }), /PSYCHOLOGIST_MFA_MODE_INVALID/);
      assert.ok(!runtimeEnvironmentProblems({}).length);
    });

    it("with mode=required a psychologist login still demands the preserved TOTP step", async () => {
      const previous = process.env.PSYCHOLOGIST_MFA_MODE;
      process.env.PSYCHOLOGIST_MFA_MODE = "required";
      try {
        const w = await world();
        await psychologist(w);
        const r = await login(w, { email: PSY_EMAIL, password: PASSWORD, ip: "203.0.113.95", expectedRole: "PSYCHOLOGIST" });
        assert.ok(r.ok);
        if (!r.ok) return;
        assert.equal(r.mfaRequired, true);
        assert.equal((await readSession(w.ctx, r.token))?.mfaCompleted, false);
      } finally {
        if (previous === undefined) delete process.env.PSYCHOLOGIST_MFA_MODE;
        else process.env.PSYCHOLOGIST_MFA_MODE = previous;
      }
    });

    it("clinical permissions stay unavailable even when granted to a signed-in psychologist", async () => {
      const w = await world();
      const psy = await psychologist(w);
      const r = await login(w, { email: PSY_EMAIL, password: PASSWORD, ip: "203.0.113.91", expectedRole: "PSYCHOLOGIST" });
      assert.ok(r.ok);
      for (const permission of ["VIEW_CLINICAL_RECORDS", "VIEW_PRIVATE_CLINICAL_NOTES", "MANAGE_CLINICAL_NOTES", "VIEW_CLINICAL_DOCUMENTS", "MANAGE_CLINICAL_DOCUMENTS"] as const) {
        const decision = authorizationService.canAccess(
          { userId: psy.userId, roles: ["PSYCHOLOGIST"], permissions: [permission], mfaCompleted: true },
          { permission },
        );
        assert.equal(decision.allowed, false, permission);
      }
    });
  });

  describe("password manager compatibility and no new MFA work", () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

    it("sign-in forms use email/username and current-password autofill hints and a Remember Me box", () => {
      for (const f of ["src/components/identity/PatientAuthForms.tsx", "src/components/identity/PracticeAuthForms.tsx"]) {
        const src = read(f);
        assert.match(src, /type="email"[\s\S]{0,80}autoComplete="username"/, f);
        assert.match(src, /autoComplete="current-password"/, f);
        assert.match(src, /name="rememberMe" type="checkbox"/, f);
      }
    });

    it("the recovery form uses one-time-code and new-password hints with a username field", () => {
      const src = read("src/components/identity/PasswordRecoveryForm.tsx");
      assert.match(src, /autoComplete="one-time-code"/);
      assert.match(src, /inputMode="numeric"/);
      assert.equal((src.match(/autoComplete="new-password"/g) ?? []).length, 2);
      assert.match(src, /name="username"/);
    });

    it("the recovery actions take no role from the client and create no session", () => {
      const src = read("src/app/account-recovery/actions.ts").split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n");
      assert.ok(!/role/i.test(src.replace(/psychologists|patients/gi, "")));
      assert.ok(!/setSessionCookie|setPatientSessionCookie|setPracticeSessionCookie|createSession/.test(src));
    });

    it("no new TOTP, authenticator or recovery-code code was added to the recovery or login paths", () => {
      for (const f of ["src/app/account-recovery/actions.ts", "src/components/identity/PasswordRecoveryForm.tsx", "src/lib/identity/fresh-password.ts"]) {
        assert.ok(!/totp|authenticator|recoveryCode|mfa/i.test(read(f).replace(/\bMFA\b/g, "")), f);
      }
    });
  });
});
