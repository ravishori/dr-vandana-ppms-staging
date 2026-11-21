import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();
const code = (p: string) =>
  readFileSync(join(ROOT, p), "utf8").split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n");
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

/** Exported async functions of a "use server" file, with their bodies. */
function exportedFunctions(src: string): { name: string; body: string }[] {
  const parts = src.split(/\nexport async function /).slice(1);
  return parts.map((p) => ({ name: p.slice(0, p.indexOf("(")), body: p }));
}

describe("practice appointment actions validate the session themselves", () => {
  const src = code("src/app/psychologist/practice/appointments/actions.ts");
  const fns = exportedFunctions(src);

  it("every exported action goes through the authoritative practice session gate", () => {
    assert.ok(fns.length >= 10);
    for (const fn of fns) {
      assert.match(
        fn.body,
        /requirePracticeAppointmentsSession\(|loadAuthorizedPracticeSession\(|requireAuthorizedPracticeSession\(|mutate\(|requirePracticeAppointmentsSession/,
        fn.name,
      );
    }
  });

  it("the gate checks the DB session, MFA completion, forced password change, role and permission", () => {
    const gate = code("src/lib/practice/session.ts");
    for (const re of [/readSession\(/, /mfaCompleted/, /mustChangePassword/, /roles:\s*\["PSYCHOLOGIST"\]/, /MANAGE_APPOINTMENT_SETTINGS/]) {
      assert.match(gate, re);
    }
  });
});

describe("patient appointment actions validate the session themselves", () => {
  const src = code("src/app/patient/appointments/actions.ts");
  const fns = exportedFunctions(src);

  it("every exported action loads and checks a server-side session", () => {
    assert.ok(fns.length >= 8);
    for (const fn of fns) {
      assert.match(fn.body, /loadBookableSession\(|requirePatientBookingSession\(|requirePatientPortalSession\(|loadPortalSession\(/, fn.name);
    }
  });

  it("services enforce the PATIENT role", () => {
    assert.match(code("src/lib/appointments/patient-portal.ts"), /roles:\s*\["PATIENT"\]/);
    assert.match(code("src/lib/appointments/booking.ts"), /roles:\s*\["PATIENT"\]/);
  });
});

describe("appointment integration boundaries", () => {
  it("uses no legacy session and leaves the public enquiry route alone", () => {
    const files = [
      ...walk(join(ROOT, "src/app/patient/appointments")),
      ...walk(join(ROOT, "src/app/psychologist/practice/appointments")),
      ...walk(join(ROOT, "src/lib/appointments")),
    ].filter((f) => /\.tsx?$/.test(f) && !f.endsWith("appointment-access-safeguards.test.ts"));
    for (const f of files) {
      assert.ok(!/question-portal|drvandana_portal_session|readSessionToken/.test(readFileSync(f, "utf8")), f);
    }
    for (const f of walk(join(ROOT, "src/app/book-appointment"))) {
      assert.ok(!/lib\/appointments|@\/app\/patient|identity/.test(readFileSync(f, "utf8")), f);
    }
  });

  it("keeps clinical access and registration off by default", () => {
    const env = readFileSync(join(ROOT, ".env.example"), "utf8");
    assert.match(env, /^CLINICAL_ACCESS_ENABLED=false\s*$/m);
    assert.match(env, /^PATIENT_REGISTRATION_ENABLED=false\s*$/m);
  });
});
