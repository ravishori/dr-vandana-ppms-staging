/**
 * Phase 1 safeguards for the integrated identity component:
 * registration disabled by default, mandatory MFA roles preserved, no
 * account-level MFA exemption mechanism, no dependency on the legacy portal.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { loadIdentityConfig } from "@/lib/identity/config";
import { MFA_REQUIRED_ROLES } from "@/lib/identity/constants";

const ROOT = process.cwd();

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "node_modules" || name === ".next") continue;
      walk(path, acc);
    } else {
      acc.push(path);
    }
  }
  return acc;
}

const original = process.env.PATIENT_REGISTRATION_ENABLED;
afterEach(() => {
  if (original === undefined) delete process.env.PATIENT_REGISTRATION_ENABLED;
  else process.env.PATIENT_REGISTRATION_ENABLED = original;
});

describe("patient registration is disabled by default", () => {
  it("is off when unset, empty or anything other than the exact string true", () => {
    delete process.env.PATIENT_REGISTRATION_ENABLED;
    assert.equal(loadIdentityConfig().registrationEnabled, false);
    for (const value of ["", " ", "false", "True", "TRUE", "1", "yes", "on", "enabled"]) {
      process.env.PATIENT_REGISTRATION_ENABLED = value;
      assert.equal(loadIdentityConfig().registrationEnabled, false, JSON.stringify(value));
    }
    process.env.PATIENT_REGISTRATION_ENABLED = "true";
    assert.equal(loadIdentityConfig().registrationEnabled, true);
  });
});

describe("preserved authentication protections", () => {
  it("keeps mandatory MFA for the psychologist and super-admin roles", () => {
    assert.ok(MFA_REQUIRED_ROLES.includes("PSYCHOLOGIST"));
    assert.ok(MFA_REQUIRED_ROLES.includes("SUPER_ADMIN"));
    assert.ok(!MFA_REQUIRED_ROLES.includes("PATIENT"));
  });

  it("has no account-level MFA exemption in source or migrations", () => {
    const pattern = /mfa_?exempt|mfaExempt|mfa_exemption|skipMfa|bypassMfa/i;
    const files = [
      ...walk(join(ROOT, "src")).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f)),
      ...walk(join(ROOT, "drizzle")).filter((f) => f.endsWith(".sql")),
    ];
    const offenders = files.filter((f) => pattern.test(readFileSync(f, "utf8")));
    assert.deepEqual(offenders, []);
  });

  it("does not depend on the legacy question portal", () => {
    const identity = walk(join(ROOT, "src", "lib", "identity")).filter((f) => f.endsWith(".ts"));
    const scripts = ["migrate-identity.ts", "provision-identity-user.ts", "apply-0007-must-change-password.ts"].map((n) =>
      join(ROOT, "scripts", n),
    );
    const importers = [...identity, ...scripts].filter((f) =>
      /from\s+["'][^"']*question-portal/.test(readFileSync(f, "utf8")),
    );
    assert.deepEqual(importers, []);
  });

  it("serves no private routes yet: only the neutral psychologist layout exists", () => {
    const privateFiles = walk(join(ROOT, "src", "app")).filter((f) =>
      /[\\/](patient|psychologist|super-admin)[\\/]/.test(f),
    );
    // Pages and route handlers belong to later components; a layout alone serves nothing.
    const servable = privateFiles.filter((f) => /[\\/](page|route)\.(ts|tsx)$/.test(f));
    assert.ok(privateFiles.length >= 1, "the neutral psychologist layout must be found (guards against a vacuous check)");
    assert.deepEqual(servable, []);
  });
});
