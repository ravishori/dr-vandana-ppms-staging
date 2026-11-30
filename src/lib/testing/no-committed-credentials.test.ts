import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { createCredentialFactory, generateTestPassword } from "@/lib/testing/credentials";
import { evaluatePasswordPolicy } from "@/lib/identity/password-policy";

// Assembled at runtime so this file does not itself contain the forbidden literal.
const FORBIDDEN = ["correct", "horse", "battery"].join("-");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(full);
  }
  return out;
}

describe("QA-Foundation Q2 generated test credentials", () => {
  it("no source file under src or scripts commits the retired literal test password", () => {
    const offenders = [...sourceFiles("src"), ...sourceFiles("scripts")].filter((f) =>
      readFileSync(f, "utf8").includes(FORBIDDEN),
    );
    assert.deepEqual(offenders, []);
  });

  it("generated passwords satisfy the real password policy and differ per label", () => {
    const a = generateTestPassword("label-a");
    const b = generateTestPassword("label-b");
    assert.equal(evaluatePasswordPolicy(a).ok, true);
    assert.equal(evaluatePasswordPolicy(b).ok, true);
    assert.notEqual(a, b);
    assert.equal(a, generateTestPassword("label-a"), "stable within one run");
  });

  it("the same seed reproduces and a different seed changes the value", () => {
    const seed = "s".repeat(40);
    const one = createCredentialFactory({ seed }).password("x");
    assert.equal(one, createCredentialFactory({ seed }).password("x"));
    assert.notEqual(one, createCredentialFactory({ seed: "t".repeat(40) }).password("x"));
  });

  it("rejects a short seed and an empty label", () => {
    assert.throws(() => createCredentialFactory({ seed: "short" }));
    assert.throws(() => generateTestPassword("  "));
  });
});
