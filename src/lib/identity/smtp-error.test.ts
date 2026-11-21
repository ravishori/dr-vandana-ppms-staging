import assert from "node:assert/strict";
import { createServer, type Server, type Socket } from "node:net";
import { afterEach, beforeEach, describe, it } from "node:test";

import { createSmtpEmailService } from "@/lib/identity/email-service";
import { classifySmtpError, SMTP_ERROR_CLASSES } from "@/lib/identity/smtp-error";

describe("classifySmtpError", () => {
  const cases: [string, unknown, string][] = [
    ["bad app password", { code: "EAUTH", responseCode: 535, response: "535-5.7.8 Username and Password not accepted" }, "auth_failed"],
    ["535 without code", { responseCode: 535 }, "auth_failed"],
    ["auth required", { responseCode: 530, response: "530 5.7.0 Authentication Required" }, "auth_required"],
    ["connection refused", { code: "ECONNECTION" }, "connection_failed"],
    ["socket reset", { code: "ECONNRESET" }, "connection_failed"],
    ["timeout", { code: "ETIMEDOUT" }, "timeout"],
    ["dns", { code: "EDNS" }, "dns_failed"],
    ["tls", { code: "ESTARTTLS" }, "tls_failed"],
    ["tls certificate", { code: "CERT_HAS_EXPIRED" }, "tls_failed"],
    ["daily quota", { code: "EENVELOPE", responseCode: 550, response: "550 5.4.5 Daily user sending limit exceeded" }, "provider_quota"],
    ["unknown recipient", { code: "EENVELOPE", responseCode: 550, response: "550 5.1.1 The email account that you tried to reach does not exist" }, "recipient_rejected"],
    ["mailbox unavailable", { responseCode: 553 }, "recipient_rejected"],
    ["greylist", { responseCode: 451, response: "451 4.3.0 try later" }, "temporary_failure"],
    ["message rejected", { code: "EMESSAGE", responseCode: 554 }, "message_rejected"],
    ["something else", { code: "SOMETHING_ELSE" }, "unknown"],
    ["not an object", "boom", "unknown"],
    ["null", null, "unknown"],
    ["empty object", {}, "unknown"],
  ];
  for (const [name, error, expected] of cases) {
    it(`${name} -> ${expected}`, () => {
      assert.equal(classifySmtpError(error), expected);
    });
  }

  it("only ever returns one of the fixed labels and never echoes message text, addresses or secrets", () => {
    const hostile = {
      code: "victim@example.invalid",
      message: "AUTH failed for user Dr.VandanaPsychologist@gmail.com password S3cretPassw0rd! code 123456",
      response: "550 5.1.1 victim@example.invalid S3cretPassw0rd! 123456",
      responseCode: 550,
    };
    const label = classifySmtpError(hostile);
    assert.ok((SMTP_ERROR_CLASSES as readonly string[]).includes(label));
    for (const secret of ["victim", "gmail", "S3cretPassw0rd", "123456", "@"]) {
      assert.ok(!label.includes(secret), secret);
    }
  });
});

/** Minimal scripted SMTP server so the real nodemailer path and error classes are exercised. */
type Mode = "auth_fail" | "rcpt_unknown" | "quota" | "temporary" | "ok";

function startFakeSmtp(mode: Mode): Promise<{ server: Server; port: number }> {
  const server = createServer((socket: Socket) => {
    let inData = false;
    let buffer = "";
    let awaitingAuth = false;
    const send = (line: string) => socket.write(`${line}\r\n`);
    send("220 fake.smtp ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index: number;
      while ((index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            send("250 2.0.0 queued");
          }
          continue;
        }
        if (awaitingAuth) {
          awaitingAuth = false;
          send(mode === "auth_fail" ? "535 5.7.8 Username and Password not accepted" : "235 2.7.0 Accepted");
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
          socket.write("250-fake.smtp\r\n250 AUTH PLAIN\r\n");
        } else if (upper.startsWith("AUTH PLAIN")) {
          if (line.trim().split(" ").length < 3) {
            awaitingAuth = true;
            send("334 ");
          } else {
            send(mode === "auth_fail" ? "535 5.7.8 Username and Password not accepted" : "235 2.7.0 Accepted");
          }
        } else if (upper.startsWith("MAIL FROM")) {
          send("250 2.1.0 OK");
        } else if (upper.startsWith("RCPT TO")) {
          if (mode === "rcpt_unknown") send("550 5.1.1 The email account does not exist");
          else if (mode === "quota") send("550 5.4.5 Daily user sending limit exceeded");
          else if (mode === "temporary") send("451 4.3.0 Temporary problem, try later");
          else send("250 2.1.5 OK");
        } else if (upper === "DATA") {
          inData = true;
          send("354 go ahead");
        } else if (upper === "QUIT") {
          send("221 bye");
          socket.end();
        } else if (upper === "RSET" || upper === "NOOP") {
          send("250 OK");
        } else {
          send("502 not implemented");
        }
      }
    });
    socket.on("error", () => undefined);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, port: typeof address === "object" && address ? address.port : 0 });
    });
  });
}

describe("createSmtpEmailService error handling and safe logging", () => {
  const KEYS = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM_EMAIL", "LOG_LEVEL"];
  const saved: Record<string, string | undefined> = {};
  const logs: string[] = [];
  const original = { error: console.error, warn: console.warn, info: console.info };
  const servers: Server[] = [];

  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
    logs.length = 0;
    console.error = console.warn = console.info = (m: unknown) => void logs.push(String(m));
  });
  afterEach(async () => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    Object.assign(console, original);
    while (servers.length) {
      const s = servers.pop() as Server;
      await new Promise((r) => s.close(() => r(undefined)));
    }
  });

  const message = {
    to: "victim@example.invalid",
    subject: "Verification code - private subject line",
    text: "Your code is 123456. Never share it.",
    html: "<p>Your code is 123456.</p>",
  };

  async function sendVia(port: number) {
    Object.assign(process.env, {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(port),
      SMTP_USER: "Dr.VandanaPsychologist@gmail.com",
      SMTP_PASSWORD: "S3cretPassw0rd!",
      SMTP_FROM_EMAIL: "Dr.VandanaPsychologist@gmail.com",
    });
    return createSmtpEmailService().send(message);
  }

  const expectations: [Mode, string][] = [
    ["auth_fail", "auth_failed"],
    ["rcpt_unknown", "recipient_rejected"],
    ["quota", "provider_quota"],
    ["temporary", "temporary_failure"],
  ];
  for (const [mode, expected] of expectations) {
    it(`${mode}: returns provider_error classified as ${expected} and logs nothing sensitive`, async () => {
      const { server, port } = await startFakeSmtp(mode);
      servers.push(server);
      const result = await sendVia(port);
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.reason, "provider_error");
      assert.equal(result.errorClass, expected);
      const joined = logs.join("\n");
      assert.match(joined, new RegExp(`"errorClass":"${expected}"`));
      for (const secret of ["victim", "S3cretPassw0rd", "123456", "private subject", "Dr.Vandana", "gmail", "127.0.0.1"]) {
        assert.ok(!joined.includes(secret), `log must not contain ${secret}`);
      }
    });
  }

  it("a working server delivers", async () => {
    const { server, port } = await startFakeSmtp("ok");
    servers.push(server);
    const result = await sendVia(port);
    assert.equal(result.ok, true);
    assert.equal(logs.length, 0);
  });

  it("an unreachable server is classified as a connection failure", async () => {
    const { server, port } = await startFakeSmtp("ok");
    await new Promise((r) => server.close(() => r(undefined)));
    const result = await sendVia(port);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.errorClass, "connection_failed");
  });

  it("missing configuration is reported without an error class and without secrets", async () => {
    for (const k of KEYS) delete process.env[k];
    const result = await createSmtpEmailService().send(message);
    assert.deepEqual(result, { ok: false, reason: "not_configured" });
    assert.ok(!logs.join("\n").includes("victim"));
  });

  it("Gmail settings select STARTTLS on port 587 (secure=false, requireTLS=true)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(process.cwd(), "src/lib/identity/email-service.ts"), "utf8");
    assert.match(src, /secure:\s*smtp\.config\.port === 465/);
    assert.match(src, /requireTLS:\s*smtp\.config\.port === 587/);
  });
});
