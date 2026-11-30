import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { authorizationService } from "@/lib/identity/authorization";
import { loginWithPassword } from "@/lib/identity/authentication";
import {
  beginMfaEnrollment,
  confirmMfaEnrollment,
  consumeRecoveryCode,
  generateTotpCodeForTests,
  verifyMfaChallenge,
} from "@/lib/identity/mfa";
import { loadPrincipal } from "@/lib/identity/principal";
import { provisionPrivilegedUser } from "@/lib/identity/provision";
import { registerPatient } from "@/lib/identity/registration";
import { sessions } from "@/lib/identity/schema";
import { isSessionMfaCompleted, readSession } from "@/lib/identity/sessions";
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

const PASSWORD = generateTestPassword("mfa-policy-transition");
const PSY = "transition-psy@example.test";
const PATIENT = "transition-patient@example.invalid";
const MIN = 60 * 1000;

describe("MFA policy transition: password-only sessions vs PSYCHOLOGIST_MFA_MODE=required", () => {
  const worlds: IdentityTestWorld[] = [];
  let savedMode: string | undefined;
  let ipCounter = 0;
  const ip = () => `203.0.113.${(ipCounter += 1) % 250}`;
  const setMode = (mode: "password_only" | "required") => {
    process.env.PSYCHOLOGIST_MFA_MODE = mode;
  };

  beforeEach(() => {
    savedMode = process.env.PSYCHOLOGIST_MFA_MODE;
    setMode("password_only");
  });
  afterEach(async () => {
    if (savedMode === undefined) delete process.env.PSYCHOLOGIST_MFA_MODE;
    else process.env.PSYCHOLOGIST_MFA_MODE = savedMode;
    while (worlds.length) await worlds.pop()?.close();
  });

  async function world() {
    const w = await createIdentityTestWorld();
    worlds.push(w);
    const psy = await provisionPrivilegedUser(w.ctx, {
      role: "PSYCHOLOGIST",
      email: PSY,
      password: PASSWORD,
      displayName: "Synthetic Psychologist",
    });
    assert.equal(psy.ok, true);
    if (!psy.ok) throw new Error("provision failed");
    return { w, userId: psy.userId };
  }

  async function activatePatient(w: IdentityTestWorld) {
    const registered = await registerPatient(w.ctx, {
      displayName: "Synthetic Patient",
      email: PATIENT,
      mobile: "9876500003",
      password: PASSWORD,
      passwordConfirm: PASSWORD,
      acceptedTerms: true,
      ip: ip(),
    });
    assert.equal(registered.ok, true);
    const token = extractTokenFromLastEmail(w.email, "verify");
    assert.ok(token);
    assert.equal((await verifyEmailToken(w.ctx, token)).ok, true);
    await requestPhoneOtpForPendingUser(w.ctx, { email: PATIENT, ip: ip() });
    const code = w.otpProvider.peekLastCode("+919876500003");
    assert.ok(code);
    assert.equal((await verifyPhoneOtpAndActivate(w.ctx, { email: PATIENT, code, ip: ip() })).ok, true);
  }

  const loginPsy = (w: IdentityTestWorld) =>
    loginWithPassword(w.ctx, { email: PSY, password: PASSWORD, ip: ip(), expectedRole: "PSYCHOLOGIST" });

  async function canManage(w: IdentityTestWorld, token: string) {
    const session = await readSession(w.ctx, token);
    if (!session) return "no-session" as const;
    const decision = authorizationService.canAccess(await loadPrincipal(w.ctx, session), {
      roles: ["PSYCHOLOGIST"],
      permission: "MANAGE_APPOINTMENT_SETTINGS",
    });
    return decision.allowed ? ("allowed" as const) : (`denied:${decision.reason}` as const);
  }

  /** Enrol TOTP and return what is needed to answer later challenges. */
  async function enrol(w: IdentityTestWorld, userId: string) {
    const begin = await beginMfaEnrollment(w.ctx, { userId });
    assert.ok(begin.ok);
    if (!begin.ok) throw new Error("begin failed");
    const ts = w.ctx.now().getTime();
    const confirmed = await confirmMfaEnrollment(w.ctx, {
      userId,
      code: generateTotpCodeForTests(begin.secretBase32, ts, PSY),
      timestamp: ts,
    });
    assert.ok(confirmed.ok);
    if (!confirmed.ok) throw new Error("confirm failed");
    return { secret: begin.secretBase32, recoveryCodes: confirmed.recoveryCodes, lastStepTs: ts };
  }

  async function answerTotp(
    w: IdentityTestWorld,
    userId: string,
    sessionId: string,
    secret: string,
    stepOffsetMs: number,
  ) {
    const ts = w.ctx.now().getTime() + stepOffsetMs;
    return verifyMfaChallenge(w.ctx, {
      userId,
      sessionId,
      code: generateTotpCodeForTests(secret, ts, PSY),
      ip: ip(),
      timestamp: ts,
    });
  }

  it("a password-only session is rejected and revoked the moment MFA becomes required", async () => {
    const { w } = await world();
    const r = await loginPsy(w);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.mfaRequired, false);
    assert.equal(await canManage(w, r.token), "allowed");
    assert.equal(await isSessionMfaCompleted(w.ctx, r.sessionId), false, "marker is not real MFA");

    setMode("required");
    assert.equal(await readSession(w.ctx, r.token), null);
    assert.equal(await canManage(w, r.token), "no-session");
    const [row] = await w.ctx.db.select().from(sessions).where(eq(sessions.id, r.sessionId));
    assert.ok(row?.revokedAt, "the row is revoked, not merely hidden");
  });

  it("the rejected session does not come back when the policy returns to password_only", async () => {
    const { w } = await world();
    const r = await loginPsy(w);
    assert.ok(r.ok);
    if (!r.ok) return;
    setMode("required");
    assert.equal(await readSession(w.ctx, r.token), null);
    setMode("password_only");
    assert.equal(await readSession(w.ctx, r.token), null, "revocation is permanent");
    const fresh = await loginPsy(w);
    assert.ok(fresh.ok);
    if (fresh.ok) assert.equal(await canManage(w, fresh.token), "allowed", "fresh password-only login works again");
  });

  it("a fresh login under required is pending MFA and gains access only after TOTP", async () => {
    const { w, userId } = await world();
    setMode("required");
    const r = await loginPsy(w);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.mfaRequired, true);
    assert.equal((await readSession(w.ctx, r.token))?.mfaCompleted, false);
    assert.equal(await canManage(w, r.token), "denied:mfa_required");

    const mfa = await enrol(w, userId);
    assert.equal(await canManage(w, r.token), "denied:mfa_required", "enrolling alone does not complete the session");
    const verified = await answerTotp(w, userId, r.sessionId, mfa.secret, 30_000);
    assert.equal(verified.ok, true);
    assert.equal((await readSession(w.ctx, r.token))?.mfaCompleted, true);
    assert.equal(await canManage(w, r.token), "allowed");
    assert.equal(await isSessionMfaCompleted(w.ctx, r.sessionId), true);
  });

  it("a psychologist who needs enrolment is told so at login and must enrol before access", async () => {
    const { w } = await world();
    setMode("required");
    const r = await loginPsy(w);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.mfaRequired, true);
    assert.equal(r.mfaEnrolled, false);
    assert.equal(await canManage(w, r.token), "denied:mfa_required");
  });

  it("an already-enrolled psychologist: old password-only session dies, fresh login needs TOTP or a recovery code", async () => {
    const { w, userId } = await world();
    setMode("required");
    const first = await loginPsy(w);
    assert.ok(first.ok);
    if (!first.ok) return;
    const mfa = await enrol(w, userId);
    setMode("password_only");
    const passwordOnly = await loginPsy(w);
    assert.ok(passwordOnly.ok);
    if (!passwordOnly.ok) return;
    assert.equal(passwordOnly.mfaRequired, false);
    assert.equal(passwordOnly.mfaEnrolled, true, "enrolment data is untouched by the policy");
    assert.equal(await canManage(w, passwordOnly.token), "allowed");

    setMode("required");
    assert.equal(await canManage(w, passwordOnly.token), "no-session");

    const viaTotp = await loginPsy(w);
    assert.ok(viaTotp.ok);
    if (!viaTotp.ok) return;
    assert.equal(viaTotp.mfaRequired, true);
    assert.equal(viaTotp.mfaEnrolled, true);
    assert.equal(await canManage(w, viaTotp.token), "denied:mfa_required");
    assert.equal((await answerTotp(w, userId, viaTotp.sessionId, mfa.secret, 90_000)).ok, true);
    assert.equal(await canManage(w, viaTotp.token), "allowed");

    const viaRecovery = await loginPsy(w);
    assert.ok(viaRecovery.ok);
    if (!viaRecovery.ok) return;
    assert.equal(await canManage(w, viaRecovery.token), "denied:mfa_required");
    const used = await consumeRecoveryCode(w.ctx, {
      userId,
      sessionId: viaRecovery.sessionId,
      code: mfa.recoveryCodes[0] as string,
      ip: ip(),
    });
    assert.equal(used.ok, true);
    assert.equal(await canManage(w, viaRecovery.token), "allowed");
    const another = await loginPsy(w);
    assert.ok(another.ok);
    if (!another.ok) return;
    const reuse = await consumeRecoveryCode(w.ctx, {
      userId,
      sessionId: another.sessionId,
      code: mfa.recoveryCodes[0] as string,
      ip: ip(),
    });
    assert.equal(reuse.ok, false, "recovery codes stay single-use");
  });

  it("a session pending MFA is not stranded when the policy goes back to password_only", async () => {
    const { w } = await world();
    setMode("required");
    const pending = await loginPsy(w);
    assert.ok(pending.ok);
    if (!pending.ok) return;
    assert.equal(await canManage(w, pending.token), "denied:mfa_required");
    setMode("password_only");
    assert.equal(await canManage(w, pending.token), "allowed");
  });

  it("patient sessions are unaffected by the policy in either direction", async () => {
    const { w } = await world();
    await activatePatient(w);
    const r = await loginWithPassword(w.ctx, { email: PATIENT, password: PASSWORD, ip: ip(), expectedRole: "PATIENT" });
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.equal(r.mfaRequired, false);
    for (const mode of ["required", "password_only", "required"] as const) {
      setMode(mode);
      const session = await readSession(w.ctx, r.token);
      assert.ok(session, `patient session valid under ${mode}`);
      assert.equal(session.mfaCompleted, true);
    }
    setMode("required");
    const again = await loginWithPassword(w.ctx, { email: PATIENT, password: PASSWORD, ip: ip(), expectedRole: "PATIENT" });
    assert.ok(again.ok);
    if (again.ok) assert.equal(again.mfaRequired, false);
  });

  it("RBAC and expiry still apply: a patient is not a psychologist, and MFA-verified sessions still expire", async () => {
    const { w, userId } = await world();
    await activatePatient(w);
    const patient = await loginWithPassword(w.ctx, { email: PATIENT, password: PASSWORD, ip: ip(), expectedRole: "PATIENT" });
    assert.ok(patient.ok);
    if (!patient.ok) return;
    assert.equal(await canManage(w, patient.token), "denied:forbidden");

    setMode("required");
    const psy = await loginPsy(w);
    assert.ok(psy.ok);
    if (!psy.ok) return;
    const mfa = await enrol(w, userId);
    assert.equal((await answerTotp(w, userId, psy.sessionId, mfa.secret, 30_000)).ok, true);
    assert.equal(await canManage(w, psy.token), "allowed");
    w.advanceMs(31 * MIN);
    assert.equal(await readSession(w.ctx, psy.token), null, "30-minute idle expiry still enforced");
  });

  it("the legacy fixtures that create completed sessions directly still work under both modes", async () => {
    const { w, userId } = await world();
    const { createSession } = await import("@/lib/identity/sessions");
    const created = await createSession(w.ctx, { userId, roles: ["PSYCHOLOGIST"], ip: ip(), mfaCompleted: true });
    for (const mode of ["password_only", "required"] as const) {
      setMode(mode);
      assert.equal((await readSession(w.ctx, created.token))?.mfaCompleted, true, mode);
    }
  });
});
