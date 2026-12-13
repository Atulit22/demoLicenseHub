// A local SMTP sink for tests: a minimal SMTP server on 127.0.0.1 (a random free port) that records every message really delivered to it.
// WHAT IT PROVES: the application's own SMTP transport (nodemailer, as configured by smtp.ts) speaks SMTP on a real TCP socket, and the outbox
// worker reacts correctly to the server's replies. WHAT IT DOES NOT PROVE: anything about a real provider (authentication, TLS, rate limits,
// SPF/DKIM/DMARC, bounces, deliverability, spam placement). A pass here is local wire-level verification, never external provider verification.
// Test-only: never imported by the app.

import { createServer, type Server, type Socket } from "node:net";

export type SinkMode =
  | "accept" //   250 to everything
  | "tempfail" // 451 to RCPT: a transient error, the sender should retry later
  | "reject" //   550 to RCPT: a permanent refusal of the recipient
  | "drop"; //    the connection is closed straight after the greeting (a provider that is up but misbehaving)

export interface SinkMessage {
  mailFrom: string;
  rcptTo: string[];
  /** The raw DATA payload: headers and body exactly as sent. */
  raw: string;
}

export interface SmtpSink {
  port: number;
  mode: SinkMode;
  messages: SinkMessage[];
  /** How many connections were accepted, delivered or not. */
  connections: number;
  url: string;
  close(): Promise<void>;
}

export async function startSmtpSink(mode: SinkMode = "accept", port = 0): Promise<SmtpSink> {
  const sockets = new Set<Socket>();
  const sink: SmtpSink = { port: 0, mode, messages: [], connections: 0, url: "", close: async () => {} };
  const server: Server = createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    sock.on("error", () => {});
    sink.connections++;
    if (sink.mode === "drop") {
      sock.destroy();
      return;
    }
    sock.write("220 sink ESMTP ready\r\n");
    let buf = "";
    let inData = false;
    let current: SinkMessage = { mailFrom: "", rcptTo: [], raw: "" };
    sock.on("data", (chunk) => {
      buf += chunk.toString("latin1");
      for (;;) {
        if (inData) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          current.raw = buf.slice(0, end);
          sink.messages.push(current);
          current = { mailFrom: "", rcptTo: [], raw: "" };
          buf = buf.slice(end + 5);
          inData = false;
          sock.write("250 2.0.0 queued\r\n");
          continue;
        }
        const nl = buf.indexOf("\r\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO" || cmd === "HELO") sock.write("250 sink\r\n");
        else if (cmd === "MAIL") {
          current = { mailFrom: /<([^>]*)>/.exec(line)?.[1] ?? "", rcptTo: [], raw: "" };
          sock.write("250 ok\r\n");
        } else if (cmd === "RCPT") {
          if (sink.mode === "tempfail") sock.write("451 4.3.0 temporary local problem, try again later\r\n");
          else if (sink.mode === "reject") sock.write("550 5.1.1 no such mailbox\r\n");
          else {
            current.rcptTo.push(/<([^>]*)>/.exec(line)?.[1] ?? "");
            sock.write("250 ok\r\n");
          }
        } else if (cmd === "DATA") {
          sock.write("354 go ahead\r\n");
          inData = true;
        } else if (cmd === "QUIT") {
          sock.write("221 bye\r\n");
          sock.end();
        } else sock.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  sink.port = (server.address() as { port: number }).port;
  sink.url = `smtp://127.0.0.1:${sink.port}`;
  sink.close = () =>
    new Promise<void>((resolve) => {
      for (const s of sockets) s.destroy();
      server.close(() => resolve());
    });
  return sink;
}

/** A header of a raw message (unfolded), or null. */
export function header(raw: string, name: string): string | null {
  const head = raw.split("\r\n\r\n")[0].replace(/\r\n[ \t]+/g, " ");
  const m = new RegExp(`^${name}:\\s*(.*)$`, "im").exec(head);
  return m ? m[1].trim() : null;
}

/** The decoded text of every part of a raw message (quoted-printable and base64 handled), so assertions read what a person would read. */
export function bodyText(raw: string): string {
  const decode = (headers: string, body: string): string => {
    const cte = /^content-transfer-encoding:\s*(\S+)/im.exec(headers)?.[1]?.toLowerCase();
    if (cte === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
    if (cte === "quoted-printable") return Buffer.from(body.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
    return body;
  };
  const [head, ...rest] = raw.split("\r\n\r\n");
  const body = rest.join("\r\n\r\n");
  const boundary = /boundary="?([^";\r\n]+)"?/i.exec(head)?.[1];
  if (!boundary) return decode(head, body);
  return body
    .split(`--${boundary}`)
    .map((part) => part.replace(/^\r\n/, ""))
    .filter((p) => p.trim() && !p.startsWith("--"))
    .map((p) => {
      const [h, ...b] = p.split("\r\n\r\n");
      return bodyText(`${h}\r\n\r\n${b.join("\r\n\r\n")}`);
    })
    .join("\n");
}
