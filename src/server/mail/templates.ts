// Transactional email templates for the outbox (src/server/repositories/emailOutbox.ts). Each returns a plain-text body (always) and a small
// HTML body. RULES: never a licence key, a password or a login token in a body (it would sit in the database in clear text); the licence
// is always "in your account". Money is shown from the order's own stored figures, never recomputed.
//
// TODO(J1): the company footer comes from site.company (legal name, address, VAT id, support email). Those are business inputs that have
// not been supplied, so the footer is empty until they are; nothing here invents them.
//
// Full G2 coverage (verify, reset, invitations, order received, refund issued ...) and snapshot tests are the next step; this file holds the
// templates the order lifecycle needs now.

import { site } from "../../lib/site";

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const money = (cents: number, currency: string) => `${currency} ${(cents / 100).toFixed(2)}`;

function footer(): { text: string; html: string } {
  const c = site.company;
  const lines = [c.legalName, c.address, c.vatId ? `VAT ${c.vatId}` : null, c.supportEmail ? `Support: ${c.supportEmail}` : null].filter((l): l is string => Boolean(l));
  return lines.length ? { text: `\n--\n${lines.join("\n")}\n`, html: `<hr><p style="color:#666;font-size:12px">${lines.map(esc).join("<br>")}</p>` } : { text: "", html: "" };
}

function render(subject: string, paragraphs: string[]): RenderedEmail {
  const f = footer();
  return { subject, text: `${paragraphs.join("\n\n")}\n${f.text}`, html: `${paragraphs.map((p) => `<p>${esc(p)}</p>`).join("")}${f.html}` };
}

const accountUrl = (siteUrl: string | null, path: string) => (siteUrl ? `${siteUrl.replace(/\/$/, "")}${path}` : path);

export interface OrderRef {
  orderNumber: string;
  totalCents: number;
  currency: string;
}

/** Paid and fulfilled: the licence is in the account. The key is NOT in the email. */
export const licenceReadyEmail = (o: OrderRef, siteUrl: string | null): RenderedEmail =>
  render(`Your licence is ready (order ${o.orderNumber})`, [
    `Thank you for your order ${o.orderNumber} (${money(o.totalCents, o.currency)}). Your payment was received and your licence is ready.`,
    `Sign in to your account to view and copy your licence key: ${accountUrl(siteUrl, "/account/orders")}`,
    "For your security we never send licence keys by email.",
  ]);

/** Paid, but we could not assign the licence yet (for example the supplier stock ran short). */
export const fulfilmentDelayedEmail = (o: OrderRef, siteUrl: string | null): RenderedEmail =>
  render(`A short delay with your order ${o.orderNumber}`, [
    `Thank you for your order ${o.orderNumber} (${money(o.totalCents, o.currency)}). Your payment was received, but we need a little longer to prepare your licence.`,
    "You have not lost anything and you do not need to do anything. We are working on it and will email you as soon as your licence is ready.",
    `You can check the status at any time in your account: ${accountUrl(siteUrl, "/account/orders")}`,
  ]);

/** A payment arrived for an order that had already failed or been cancelled: the money is being returned. */
export const latePaymentRefundEmail = (o: OrderRef, siteUrl: string | null): RenderedEmail =>
  render(`We are refunding a payment for order ${o.orderNumber}`, [
    `We received a payment of ${money(o.totalCents, o.currency)} for order ${o.orderNumber} after that order had already been cancelled or had failed, so no licence was issued for it.`,
    "We are returning the full amount to your original payment method. Depending on your bank this can take a few days to show.",
    `If you still want the product, you can order it again: ${accountUrl(siteUrl, "/products")}`,
  ]);

/** The payment did not complete (declined, abandoned and expired). */
export const paymentFailedEmail = (o: OrderRef, siteUrl: string | null): RenderedEmail =>
  render(`Your payment for order ${o.orderNumber} did not go through`, [
    `Your payment for order ${o.orderNumber} (${money(o.totalCents, o.currency)}) was not completed, so the order was cancelled and nothing was charged.`,
    `If you still want the product, you can order it again: ${accountUrl(siteUrl, "/products")}`,
  ]);

/** Support answered a ticket. The reply itself stays in the account (it may mention order details); the email only points there. */
export const supportReplyEmail = (t: { number: string; subject: string }, siteUrl: string | null): RenderedEmail =>
  render(`We replied to your support request ${t.number}`, [
    `There is a new reply to your support request "${t.subject}" (${t.number}).`,
    `Read it and answer in your account: ${accountUrl(siteUrl, "/account/support")}`,
  ]);

/** A refund request was approved or declined. */
export const refundRequestDecidedEmail = (r: { number: string; orderNumber: string; approved: boolean; note: string }, siteUrl: string | null): RenderedEmail =>
  render(r.approved ? `Your refund for order ${r.orderNumber} has been approved` : `About your refund request for order ${r.orderNumber}`, [
    r.approved
      ? `We approved your refund request for order ${r.orderNumber} (${r.number}). The refund has been sent to your payment provider; depending on your bank it can take a few days to show.`
      : `We looked at your refund request for order ${r.orderNumber} (${r.number}) and could not approve it.`,
    `Our note: ${r.note}`,
    `You can reply in your account: ${accountUrl(siteUrl, "/account/support")}`,
  ]);
