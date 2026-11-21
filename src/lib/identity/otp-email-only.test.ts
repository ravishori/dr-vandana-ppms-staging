import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { loadIdentityConfig } from "@/lib/identity/config";
import { createMemoryEmailService } from "@/lib/identity/email-service";
import { selectRuntimeOtpProvider } from "@/lib/identity/otp-providers/select";

const KEYS = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM_EMAIL"];

describe("OTP_PROVIDER=smtp (email-only delivery)", () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const configure = () =>
    Object.assign(process.env, {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: "11025",
      SMTP_USER: "local",
      SMTP_PASSWORD: "local",
      SMTP_FROM_EMAIL: "noreply@example.invalid",
    });
  const config = (nodeEnv: "development" | "production") =>
    loadIdentityConfig({ nodeEnv, otpProvider: "smtp", sessionSecret: "x".repeat(40) });

  for (const nodeEnv of ["development", "production"] as const) {
    it(`${nodeEnv}: email OTPs are delivered through the email service and SMS stays fail-closed`, async () => {
      configure();
      const email = createMemoryEmailService();
      const provider = selectRuntimeOtpProvider({ config: config(nodeEnv), email });
      const mail = await provider.deliver({
        destination: "someone@example.invalid",
        purpose: "PASSWORD_RESET",
        channel: "EMAIL",
        code: "123456",
        userId: "u",
      } as never);
      assert.equal(mail.ok, true);
      assert.equal(email.messages.length, 1);
      assert.equal(email.messages[0]?.to, "someone@example.invalid");
      const sms = await provider.deliver({
        destination: "+919876500000",
        purpose: "PASSWORD_RESET",
        channel: "SMS",
        code: "123456",
        userId: "u",
      } as never);
      assert.equal(sms.ok, false);
    });

    it(`${nodeEnv}: without SMTP configuration delivery fails closed`, async () => {
      for (const k of KEYS) delete process.env[k];
      const email = createMemoryEmailService();
      const provider = selectRuntimeOtpProvider({ config: config(nodeEnv), email });
      const r = await provider.deliver({ destination: "someone@example.invalid", purpose: "PASSWORD_RESET", channel: "EMAIL", code: "123456", userId: "u" } as never);
      assert.equal(r.ok, false);
      assert.equal(email.messages.length, 0);
    });
  }
});
