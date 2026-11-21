import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SYNTHETIC_STAGING_PATIENT } from "@/lib/identity/provision-synthetic-patient";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const code = (p: string) =>
  read(p).split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n");
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

describe("patient authentication: independent server-side validation", () => {
  it("the account page and consent action validate session, PATIENT role and MFA state themselves", () => {
    for (const f of ["src/app/patient/account/page.tsx", "src/app/patient/account/actions.ts"]) {
      const src = code(f);
      assert.match(src, /readSession\(/, f);
      assert.match(src, /loadPrincipal\(/, f);
      assert.match(src, /roles\.includes\("PATIENT"\)/, f);
      assert.match(src, /mfaCompleted/, f);
    }
  });

  it("patient login only accepts the PATIENT role", () => {
    assert.match(code("src/app/patient/actions.ts"), /expectedRole:\s*"PATIENT"/);
  });

  it("registration is gated server-side, not only by the page", () => {
    assert.match(code("src/app/patient/actions.ts"), /if \(!isRegistrationAvailable\(\)\)/);
  });
});

describe("patient authentication: no legacy dependency", () => {
  it("patient pages, forms and actions do not touch the legacy question portal or its cookie", () => {
    const files = [
      ...walk(join(ROOT, "src/app/patient")),
      ...walk(join(ROOT, "src/components/identity")),
    ].filter((f) => /\.tsx?$/.test(f));
    assert.ok(files.length >= 10);
    for (const f of files) {
      assert.ok(!/question-portal|drvandana_portal_session|readSessionToken/.test(readFileSync(f, "utf8")), f);
    }
  });

  it("the public appointment enquiry route does not import patient code", () => {
    for (const f of walk(join(ROOT, "src/app/book-appointment"))) {
      assert.ok(!/@\/app\/patient|identity/.test(readFileSync(f, "utf8")), f);
    }
  });
});

describe("synthetic patient", () => {
  it("uses the reserved .invalid address and no personal mailbox", () => {
    assert.equal(SYNTHETIC_STAGING_PATIENT.email, "patient001@example.invalid");
    const src = read("src/lib/identity/provision-synthetic-patient.ts");
    assert.ok(!/gmail|ravishori/i.test(src));
  });
});
