import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const code = (p: string) =>
  read(p).split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n");
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

describe("psychologist authentication UI", () => {
  const actions = code("src/app/practice-auth/actions.ts");

  it("login never takes the role from the client; the database role is checked", () => {
    const login = actions.slice(actions.indexOf("export async function practiceLoginAction"));
    const head = login.slice(0, 1400);
    assert.ok(!/role:\s*"PSYCHOLOGIST" \| "SUPER_ADMIN"/.test(login.slice(0, 200)));
    assert.match(head, /expectedRole:\s*"PSYCHOLOGIST"/);
    assert.ok(!/input\.role/.test(head));
  });

  it("MFA actions require a valid pending session with the expected role", () => {
    assert.match(actions, /async function requirePendingMfaSession/);
    for (const name of ["startMfaEnrollmentAction", "confirmMfaEnrollmentAction", "verifyMfaAction"]) {
      const body = actions.slice(actions.indexOf(`export async function ${name}`));
      assert.match(body.slice(0, 400), /requirePendingMfaSession\(/, name);
    }
  });

  it("password change requires a session with completed MFA and the role", () => {
    const body = actions.slice(actions.indexOf("export async function practiceChangePasswordAction"));
    const head = body.slice(0, 900);
    assert.match(head, /mfaCompleted/);
    assert.match(head, /roles\.includes\(input\.role\)/);
  });

  it("MFA and change-password pages validate the database session server-side", () => {
    for (const [f, stage] of [
      ["src/app/psychologist/practice/mfa/page.tsx", "mfa"],
      ["src/app/psychologist/practice/change-password/page.tsx", "password"],
    ]) {
      assert.ok(code(f).includes(`await requirePsychologistAuthStage("${stage}")`), f);
    }
    const helper = code("src/lib/practice/page-session.ts");
    for (const re of [/readSession\(/, /loadPrincipal\(/, /roles\.includes\("PSYCHOLOGIST"\)/, /mfaCompleted/]) {
      assert.match(helper, re);
    }
  });

  it("appointment pages stay behind the full practice session gate", () => {
    const gate = code("src/lib/practice/session.ts");
    for (const re of [/mfaCompleted/, /mustChangePassword/, /MANAGE_APPOINTMENT_SETTINGS/]) {
      assert.match(gate, re);
    }
    assert.match(code("src/app/psychologist/practice/appointments/actions.ts"), /requireAuthorizedPracticeSession\(/);
  });

  it("introduces no MFA exemption and keeps TOTP/recovery logic untouched in identity/mfa", () => {
    const files = [...walk(join(ROOT, "src/app/psychologist")), ...walk(join(ROOT, "src/components/identity")), join(ROOT, "src/app/practice-auth/actions.ts")]
      .filter((f) => /\.tsx?$/.test(f));
    for (const f of files) {
      assert.ok(!/mfa_?exempt|skipMfa|bypassMfa|mfaExempt/i.test(readFileSync(f, "utf8")), f);
    }
    assert.match(read("src/lib/identity/mfa.ts"), /consumeRecoveryCode/);
  });

  it("references no legacy question portal and no super-admin route", () => {
    for (const f of walk(join(ROOT, "src/app/psychologist")).filter((x) => /\.tsx?$/.test(x))) {
      assert.ok(!/question-portal|question portal|\/psychologist\/login|drvandana_portal_session/i.test(readFileSync(f, "utf8").replace(/^\s*(\*|\/\/).*$/gm, "")), f);
    }
  });
});
