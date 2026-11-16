import assert from "node:assert/strict";
import { test } from "node:test";
import { createSmtpEmailSender, createSmtpTransport, smtpConfig } from "./smtp";

type Sent = { from: string; to: string; subject: string; text: string; html?: string; messageId?: string };
const fakeTransporter = () => {
  const sent: Sent[] = [];
  return { sent, t: { sendMail: async (m: Sent) => (sent.push(m), { messageId: m.messageId ?? "<x@y>" }) } as never };
};
const C = { url: "smtps://u:p@smtp.example.test:465", from: "LicenseHub <no-reply@example.test>" };

test("SMTP is configured only with both a smtp(s) URL and a sender", () => {
  assert.equal(smtpConfig({}), null);
  assert.equal(smtpConfig({ SMTP_URL: C.url }), null);
  assert.equal(smtpConfig({ SMTP_URL: "http://x", MAIL_FROM: C.from }), null);
  assert.deepEqual(smtpConfig({ SMTP_URL: C.url, MAIL_FROM: C.from }), C);
});

test("the outbox transport sends from the configured sender and uses the outbox id as Message-ID", async () => {
  const { sent, t } = fakeTransporter();
  const out = await createSmtpTransport(C, t).send({ messageKey: "out_1", to: "a@example.test", subject: "S", text: "T", html: null });
  assert.equal(sent[0].from, C.from);
  assert.equal(sent[0].messageId, "<out_1@example.test>");
  assert.equal(out.providerMessageId, "<out_1@example.test>");
});

test("token emails link to the site with the token in the fragment, never in the query", async () => {
  const { sent, t } = fakeTransporter();
  const s = createSmtpEmailSender(C, "https://shop.example.test/", t);
  const expiresAt = new Date(Date.now() + 3_600_000);
  await s.sendVerificationEmail({ to: "a@example.test", name: "Ann", token: "tok_123", expiresAt });
  await s.sendPasswordResetEmail({ to: "a@example.test", name: null, token: "tok_456", expiresAt });
  await s.sendAdminInvitationEmail({ to: "b@example.test", name: null, token: "tok_789", expiresAt, invitedBy: "Root", role: "admin" });
  assert.match(sent[0].text, /https:\/\/shop\.example\.test\/verify-email#token=tok_123/);
  assert.match(sent[1].text, /\/reset-password#token=tok_456/);
  assert.match(sent[2].text, /\/admin\/accept-invite#token=tok_789/);
  assert.ok(sent.every((m) => !m.text.includes("?token=")));
  assert.equal(s.delivers, true);
});

// ---------- the real nodemailer wire path against a local SMTP sink (no provider, nothing leaves this machine) ----------

import { createServer, type Server } from "node:net";

/** A minimal SMTP server on 127.0.0.1: records each DATA payload; `rejectRecipient` makes RCPT fail with a 550. */
async function smtpSink(): Promise<{ port: number; messages: string[]; rejectRecipient: boolean; close(): Promise<void> }> {
  const sink = { port: 0, messages: [] as string[], rejectRecipient: false, close: async () => {} };
  const server: Server = createServer((sock) => {
    sock.write("220 sink ESMTP\r\n");
    let buf = "";
    let inData = false;
    sock.on("data", (chunk) => {
      buf += chunk.toString("latin1");
      for (;;) {
        if (inData) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          sink.messages.push(buf.slice(0, end));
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
        else if (cmd === "RCPT") sock.write(sink.rejectRecipient ? "550 5.1.1 no such mailbox\r\n" : "250 ok\r\n");
        else if (cmd === "DATA") {
          sock.write("354 go ahead\r\n");
          inData = true;
        } else if (cmd === "QUIT") {
          sock.write("221 bye\r\n");
          sock.end();
        } else sock.write("250 ok\r\n");
      }
    });
    sock.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  sink.port = (server.address() as { port: number }).port;
  sink.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return sink;
}
const decodeQp = (s: string) => s.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

test("wire level: an outbox message and a password-reset email are really delivered over SMTP with the right headers and fragment link", async () => {
  const sink = await smtpSink();
  try {
    const cfg = { url: `smtp://127.0.0.1:${sink.port}`, from: "LicenseHub <no-reply@example.test>" };
    const out = await createSmtpTransport(cfg).send({ messageKey: "out_wire1", to: "buyer@example.test", subject: "Your order", text: "Thanks for your order", html: null });
    assert.equal(out.providerMessageId, "<out_wire1@example.test>");
    await createSmtpEmailSender(cfg, "https://shop.example.test").sendPasswordResetEmail({ to: "buyer@example.test", name: null, token: "tok+/=1", expiresAt: new Date(Date.now() + 3_600_000) });
    assert.equal(sink.messages.length, 2);
    const [order, reset] = sink.messages;
    assert.match(order, /^From: LicenseHub <no-reply@example\.test>/m);
    assert.match(order, /^To: buyer@example\.test/m);
    assert.match(order, /^Subject: Your order/m);
    assert.match(order, /^Message-ID: <out_wire1@example\.test>/m, "the outbox id is the Message-ID");
    assert.match(decodeQp(order), /Thanks for your order/);
    const body = decodeQp(reset);
    assert.match(body, /https:\/\/shop\.example\.test\/reset-password#token=tok%2B%2F%3D1/, "the token is in the fragment, URL-encoded");
    assert.doesNotMatch(body, /reset-password\?token/, "never in the query string");
  } finally {
    await sink.close();
  }
});

test("wire level: a refused recipient (550) makes send() throw, so the outbox retries and eventually dead-letters instead of losing the message", async () => {
  const sink = await smtpSink();
  sink.rejectRecipient = true;
  try {
    await assert.rejects(createSmtpTransport({ url: `smtp://127.0.0.1:${sink.port}`, from: "LicenseHub <no-reply@example.test>" }).send({ messageKey: "out_wire2", to: "nobody@example.test", subject: "S", text: "T", html: null }), /550|no such mailbox|Recipient/i);
    assert.equal(sink.messages.length, 0);
  } finally {
    await sink.close();
  }
});

test("wire level: a refused connection throws (provider down) rather than reporting success", async () => {
  const sink = await smtpSink();
  const port = sink.port;
  await sink.close();
  await assert.rejects(createSmtpTransport({ url: `smtp://127.0.0.1:${port}`, from: "LicenseHub <no-reply@example.test>" }).send({ messageKey: "out_wire3", to: "a@example.test", subject: "S", text: "T", html: null }));
});
