/**
 * DEVELOPMENT ONLY. A zero-cost, zero-download local mail catcher.
 * Accepts SMTP on 127.0.0.1:<SMTP_SINK_PORT|11025> with no authentication or TLS and keeps messages in memory.
 * Read them with:  GET http://127.0.0.1:<SMTP_SINK_HTTP_PORT|18025>/messages  (JSON, newest last)
 * Binds to loopback only and refuses to start when NODE_ENV=production or APP_ENVIRONMENT is staging/production.
 * Never use it to send real mail; nothing leaves the machine.
 */
import http from "node:http";
import net from "node:net";

const env = process.env.APP_ENVIRONMENT;
if (process.env.NODE_ENV === "production" || env === "staging" || env === "production") {
  console.error("dev-smtp-sink refuses to run outside a local development environment.");
  process.exit(1);
}

const smtpPort = Number(process.env.SMTP_SINK_PORT ?? 11025);
const httpPort = Number(process.env.SMTP_SINK_HTTP_PORT ?? 18025);
const messages = [];

net
  .createServer((socket) => {
    let inData = false;
    let buffer = "";
    let current = { from: "", to: [], raw: "" };
    socket.write("220 dev-smtp-sink ready\r\n");
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index;
      while (inData ? buffer.includes("\r\n.\r\n") || buffer.startsWith(".\r\n") : (index = buffer.indexOf("\r\n")) >= 0) {
        if (inData) {
          const end = buffer.startsWith(".\r\n") ? 0 : buffer.indexOf("\r\n.\r\n");
          current.raw = buffer.slice(0, end);
          buffer = buffer.slice(end + (end === 0 ? 3 : 5));
          messages.push({ receivedAt: new Date().toISOString(), from: current.from, to: current.to, raw: current.raw });
          if (messages.length > 200) {
            messages.shift(); // bounded memory: this is a development tool
          }
          current = { from: "", to: [], raw: "" };
          inData = false;
          socket.write("250 queued\r\n");
          continue;
        }
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) socket.write("250 dev-smtp-sink\r\n");
        else if (upper.startsWith("MAIL FROM")) {
          current.from = line.slice(10).trim();
          socket.write("250 ok\r\n");
        } else if (upper.startsWith("RCPT TO")) {
          current.to.push(line.slice(8).trim());
          socket.write("250 ok\r\n");
        } else if (upper === "DATA") {
          inData = true;
          socket.write("354 end with <CRLF>.<CRLF>\r\n");
        } else if (upper === "QUIT") {
          socket.end("221 bye\r\n");
        } else socket.write("250 ok\r\n");
      }
    });
  })
  .listen(smtpPort, "127.0.0.1", () => console.log(`SMTP sink on 127.0.0.1:${smtpPort}`));

http
  .createServer((req, res) => {
    if (req.url === "/messages") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(messages));
    } else if (req.method === "DELETE" && req.url === "/messages") {
      messages.length = 0;
      res.end("cleared");
    } else {
      res.statusCode = 404;
      res.end();
    }
  })
  .listen(httpPort, "127.0.0.1", () => console.log(`Message viewer on http://127.0.0.1:${httpPort}/messages`));
