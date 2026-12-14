// Transactional email templates for the outbox (src/server/repositories/emailOutbox.ts). Each returns a plain-text body (always) and a small
// HTML body. RULES: never a licence key, a password or a login token in a body (it would sit in the database in clear text); the licence
// is always "in your account". Money is shown from the order's own stored figures, never recomputed.
//
// The seller footer (legal name, address, registration, VAT, support contact) is added when a message is enqueued
// (repositories/emailOutbox.ts) from Admin > Settings, falling back to site.company; unset fields are omitted, nothing is invented.
//
// Covered: licence ready, fulfilment delayed, payment failed, late-payment refund, refund completed, support reply, refund request decided,
// provider-case alert (auth emails live in src/server/auth/email.ts). Not yet: operator alerts for new tickets and low stock; snapshot tests. This
// file holds the templates the order lifecycle needs now.

import { sellerLines, type SellerDetails } from "../../lib/sellerDetails";

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const money = (cents: number, currency: string) => `${currency} ${(cents / 100).toFixed(2)}`;

/** The seller footer block for a message, or empty strings when no seller detail is set. */
export function sellerFooter(seller: SellerDetails): { text: string; html: string } {
  const lines = sellerLines(seller, { contact: true });
  if (!lines.length) return { text: "", html: "" };
  return { text: `\n--\n${lines.join("\n")}\n`, html: `<hr><p style="color:#666;font-size:12px">${lines.map(esc).join("<br>")}</p>` };
}

function render(subject: string, paragraphs: string[]): RenderedEmail {
  return { subject, text: `${paragraphs.join("\n\n")}\n`, html: paragraphs.map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("") };
}

const accountUrl = (siteUrl: string | null, path: string) => (siteUrl ? `${siteUrl.replace(/\/$/, "")}${path}` : path);

export interface OrderRef {
  orderNumber: string;
  totalCents: number;
  currency: string;
}

export interface ProviderCaseAlert {
  kind: "refund" | "dispute";
  classification: string;
  providerObjectId: string;
  providerStatus: string;
  amountCents: number;
  currency: string;
  dueBy: Date | null;
  orderNumber: string | null;
  holdsPayment: boolean;
  /** "new" the first time, "update" when the provider's status changed, "reopened" when a resolved case changed again. */
  change: "new" | "update" | "reopened";
}

/**
 * To the operators (never a customer): the payment provider reports a refund or dispute Tresbizz did not make and cannot reconcile.
 * Nothing in it is a customer's name, email or address. It does not say anything was fixed: it says what needs a person.
 */
export const providerCaseAlertEmail = (a: ProviderCaseAlert, siteUrl: string | null): RenderedEmail => {
  const what = a.kind === "dispute" ? "dispute" : a.classification === "unresolved_refund" ? "refund (cannot yet be told apart from one Tresbizz made)" : "refund made outside Tresbizz";
  const lead = a.change === "reopened" ? "A case you had resolved has changed at the provider: " : a.change === "update" ? "Update: " : "";
  return render(`${lead}Payment provider ${a.kind} needs review${a.orderNumber ? ` (order ${a.orderNumber})` : ""}`, [
    `${lead}Stripe reports a ${what}: ${a.providerObjectId}, status "${a.providerStatus}", ${money(a.amountCents, a.currency)}${a.orderNumber ? `, for order ${a.orderNumber}` : ", which could not be tied to one Tresbizz payment"}.`,
    ...(a.dueBy ? [`Evidence is due at the provider by ${a.dueBy.toISOString().slice(0, 10)} (UTC). Tresbizz does not respond to disputes.`] : []),
    a.holdsPayment ? "Tresbizz will not create or send any refund for this payment until an administrator releases the hold. No licence, order or refund record has been changed." : "No licence, order or refund record has been changed, and no refund hold was placed because the payment could not be proven.",
    `Review it at ${accountUrl(siteUrl, "/admin/exceptions")}. This message only says the case exists; it is not a sign that anyone has acted.`,
  ]);
};

/** To the operators: products at or below their low-stock level that were not already flagged. Product names and counts only. */
export const lowStockAlertEmail = (items: { name: string; variantLabel: string | null; available: number }[], siteUrl: string | null): RenderedEmail =>
  render(`Low stock: ${items.length} product${items.length === 1 ? "" : "s"} need${items.length === 1 ? "s" : ""} licence keys`, [
    "These products have fallen to or below their low-stock level. Customers cannot buy a product with no available keys.",
    ...items.slice(0, 25).map((i) => `${i.name}${i.variantLabel ? ` (${i.variantLabel})` : ""}: ${i.available} available${i.available === 0 ? " (OUT OF STOCK)" : ""}`),
    ...(items.length > 25 ? [`...and ${items.length - 25} more.`] : []),
    `Add keys at ${accountUrl(siteUrl, "/admin/licences")}. You are told once per product until it is restocked.`,
  ]);

/**
 * To the operators: unsold stock that is approaching, or has passed, the expiry the SUPPLIER confirmed. Product names, counts and recorded dates only;
 * never a key, and no date that was not recorded by a person.
 */
export const expiringStockAlertEmail = (
  items: { name: string; variantLabel: string | null; sku: string | null; expiring: number; expired: number; earliestExpiresAt: Date; sellableBeyond: number }[],
  siteUrl: string | null,
  warningDays: number,
): RenderedEmail => {
  const line = (i: (typeof items)[number]) => {
    const parts = [
      i.expiring > 0 ? `${i.expiring} unsold key${i.expiring === 1 ? "" : "s"} expire within ${warningDays} days` : null,
      i.expired > 0 ? `${i.expired} unsold key${i.expired === 1 ? " has" : "s have"} already expired and cannot be sold` : null,
    ].filter(Boolean).join("; ");
    const rest = i.sellableBeyond === 0 ? "NO other unsold keys remain: the product will run out." : `${i.sellableBeyond} other unsold key${i.sellableBeyond === 1 ? "" : "s"} remain sellable beyond that.`;
    return `${i.name}${i.variantLabel ? ` (${i.variantLabel})` : ""}${i.sku ? ` [${i.sku}]` : ""}: ${parts}. Earliest recorded expiry ${i.earliestExpiresAt.toISOString().slice(0, 16).replace("T", " ")} UTC. ${rest}`;
  };
  return render(`Licence keys nearing expiry: ${items.length} product${items.length === 1 ? "" : "s"}`, [
    `These unsold keys have a supplier-confirmed expiry within ${warningDays} days (or already passed). A key past its expiry is never sold. Dates are the ones recorded in the admin console; none is estimated.`,
    ...items.slice(0, 25).map(line),
    ...(items.length > 25 ? [`...and ${items.length - 25} more.`] : []),
    `Review stock at ${accountUrl(siteUrl, "/admin/inventory")} and ask the supplier for replacements if needed. You are told once per key for each warning period.`,
  ]);
};

/** To the operators: a customer opened a support ticket. No customer name, email or message text: those stay in the admin console. */
export const newTicketAlertEmail = (t: { number: string; category: string; refundRequest: boolean; licenceReport: boolean }, siteUrl: string | null): RenderedEmail =>
  render(`New support ${t.licenceReport ? "licence-key report" : t.refundRequest ? "refund request" : "request"} ${t.number}`, [
    `A customer opened support ticket ${t.number} (category: ${t.category}${t.refundRequest ? ", with a refund request" : ""}${t.licenceReport ? ", reporting a key that does not work" : ""}).`,
    `Read and answer it at ${accountUrl(siteUrl, "/admin/support")}.`,
  ]);

/** Paid and fulfilled: the licence is in the account. The key is NOT in the email. */
export const licenceReadyEmail = (o: OrderRef, siteUrl: string | null): RenderedEmail =>
  render(`Your licence is ready (order ${o.orderNumber})`, [
    `Thank you for your order ${o.orderNumber} (${money(o.totalCents, o.currency)}). Your payment was received and your licence is ready.`,
    `Sign in to your account to view and copy your licence key: ${accountUrl(siteUrl, "/account/orders")}`,
    "For your security we never send licence keys by email.",
  ]);

/** MANUAL fulfilment recorded by the team: the licence was emailed to the customer by hand. The key is NOT in this message (it never is). */
export const orderFulfilledManualEmail = (o: OrderRef, siteUrl: string | null): RenderedEmail =>
  render(`Your order ${o.orderNumber} is complete`, [
    `Your order ${o.orderNumber} (${money(o.totalCents, o.currency)}) has been fulfilled. Our team has sent your licence details to you in a separate email.`,
    "If you cannot find it, check your spam folder, then contact us from the Help page and quote the order number.",
    `Your invoice and order details are in your account: ${accountUrl(siteUrl, "/account/orders")}`,
  ]);

/** Paid and waiting for staff to review the order (fulfilment is always manual). No licence has been delivered; the key is never in an email. */
export const paymentReceivedEmail = (o: OrderRef, siteUrl: string | null): RenderedEmail =>
  render(`We received your payment (order ${o.orderNumber})`, [
    `Thank you for your order ${o.orderNumber} (${money(o.totalCents, o.currency)}). Your payment was received.`,
    "Our team checks each order before the licence is released to you. You do not need to do anything: we will email you as soon as your licence is ready.",
    `You can check the status at any time in your account: ${accountUrl(siteUrl, "/account/orders")}`,
  ]);

export interface OrderEmailLine {
  name: string;
  variantLabel: string | null;
  quantity: number;
  unitPriceCents: number;
  /** Line total as charged (after any discount, before tax). */
  netCents: number;
}

export interface OrderEmailDetails extends OrderRef {
  orderId: string;
  placedAt: Date;
  customerName: string | null;
  customerEmail: string;
  lines: readonly OrderEmailLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  paymentStatus: string;
  paymentProvider: string | null;
  paymentReference: string | null;
  invoiceNumber: string | null;
  customerNote: string | null;
  /** The phone number from checkout (null = not given). */
  customerPhone?: string | null;
  /** The billing details as they were at order time (the country is the one tax was worked out for). */
  billing?: { name: string; company: string | null; line1: string; line2: string | null; city: string; region: string | null; postalCode: string | null; countryCode: string; vatId: string | null } | null;
  /** The signed, expiring invoice link (commerce/invoiceLink.ts); null = none could be made, the email points at the account page instead. */
  invoiceUrl?: string | null;
}

const countryLabel = (code: string): string => {
  try {
    const name = new Intl.DisplayNames(["en"], { type: "region" }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
};

const lineText = (l: OrderEmailLine, currency: string) => `- ${l.name}${l.variantLabel ? ` (${l.variantLabel})` : ""} x ${l.quantity} @ ${money(l.unitPriceCents, currency)} = ${money(l.netCents, currency)}`;
const totalsText = (o: OrderEmailDetails) => [
  `Subtotal (excl. VAT): ${money(o.subtotalCents, o.currency)}`,
  ...(o.discountCents > 0 ? [`Discount: -${money(o.discountCents, o.currency)}`] : []),
  `VAT: ${money(o.taxCents, o.currency)}`,
  `Total: ${money(o.totalCents, o.currency)}`,
].join("\n");

/**
 * To the CUSTOMER, queued when the payment is confirmed: the order confirmation with the order details, the payment information and where to get
 * the invoice. It never contains a licence key; it says the team delivers the licence by hand to this address after reviewing the order.
 */
export const orderConfirmationEmail = (o: OrderEmailDetails, siteUrl: string | null): RenderedEmail =>
  render(`Order confirmation ${o.orderNumber}: we received your payment`, [
    `Thank you for your order ${o.orderNumber}. Your payment was received.`,
    ["Order details", ...o.lines.map((l) => lineText(l, o.currency)), totalsText(o)].join("\n"),
    `Payment: ${o.paymentStatus === "paid" ? "Paid" : o.paymentStatus}${o.paymentProvider ? ` by ${o.paymentProvider}` : ""}${o.paymentReference ? ` (reference ${o.paymentReference})` : ""}. Currency: ${o.currency}.`,
    o.invoiceUrl
      ? `Invoice${o.invoiceNumber ? ` ${o.invoiceNumber}` : ""}: download the PDF with this secure link (no sign-in needed; keep it private, it expires after a year): ${o.invoiceUrl}`
      : `Invoice${o.invoiceNumber ? ` ${o.invoiceNumber}` : ""}: download the PDF from your account: ${accountUrl(siteUrl, "/account/orders")}`,
    "What happens next: our team checks each order and then sends your licence key by email to this address. Your licence is not in this message. If your product needs activation we will help you with it. You do not need to do anything else.",
  ]);

/**
 * To the TRESBIZZ TEAM (an internal mailbox, never the customer): a new paid order is waiting for manual fulfilment. It carries what the team needs to
 * process the order. The customer's note is untrusted text: it is quoted, on its own lines, and HTML-escaped. It contains no licence key.
 */
export const teamOrderEmail = (o: OrderEmailDetails, siteUrl: string | null): RenderedEmail =>
  render(`New order ${o.orderNumber}: ${money(o.totalCents, o.currency)} (${o.paymentStatus}), awaiting manual fulfilment`, [
    ["NEW ORDER - ACTION REQUIRED: obtain the licence and send it to the customer, then mark the order fulfilled.",
      `Order ID: ${o.orderId}`,
      `Order number: ${o.orderNumber}`,
      `Order date (UTC): ${o.placedAt.toISOString().replace("T", " ").slice(0, 19)}`].join("\n"),
    ["Customer", `Name: ${o.customerName ?? "(not given)"}`, `Email: ${o.customerEmail}`, `Phone: ${o.customerPhone ?? "(not given)"}`, ...(o.billing ? [`Country: ${countryLabel(o.billing.countryCode)}`] : [])].join("\n"),
    ...(o.billing ? [["Billing details", ...(o.billing.company ? [`Company: ${o.billing.company}`] : []), `Name: ${o.billing.name}`, `Address: ${[o.billing.line1, o.billing.line2, o.billing.city, o.billing.region, o.billing.postalCode].filter(Boolean).join(", ")}`, ...(o.billing.vatId ? [`VAT ID: ${o.billing.vatId}`] : [])].join("\n")] : []),
    ["Purchased", ...o.lines.map((l) => lineText(l, o.currency)), totalsText(o)].join("\n"),
    [`Order amount: ${money(o.totalCents, o.currency)}`, `Currency: ${o.currency}`, `Payment status: ${o.paymentStatus}${o.paymentProvider ? ` (${o.paymentProvider}${o.paymentReference ? `, ${o.paymentReference}` : ""})` : ""}`, ...(o.invoiceNumber ? [`Invoice: ${o.invoiceNumber}`] : [])].join("\n"),
    ["Customer requirements / notes:", o.customerNote ? o.customerNote : "(none)"].join("\n"),
    `Open the order: ${accountUrl(siteUrl, `/admin/orders/${o.orderId}`)}`,
  ]);

/**
 * The team's own welcome email, sent by staff after they have looked at the order (a stage separate from the automatic payment receipt and from
 * the licence email). It says what happens next; it never contains a licence key and does not say the licence is ready.
 */
export const welcomeEmail = (o: OrderRef, siteUrl: string | null): RenderedEmail =>
  render(`Welcome to Tresbizz (order ${o.orderNumber})`, [
    `Thank you for choosing Tresbizz. Your order ${o.orderNumber} (${money(o.totalCents, o.currency)}) has been paid and our team has reviewed it.`,
    "We prepare each licence by hand. Your licence will be assigned to your order shortly, and we will send you a separate email as soon as it is ready. Nothing more is needed from you.",
    `You can follow your order in your account at any time: ${accountUrl(siteUrl, "/account/orders")}`,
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
  render(`About your payment for order ${o.orderNumber}`, [
    `We received a payment of ${money(o.totalCents, o.currency)} for order ${o.orderNumber} after that order had already been cancelled or had failed, so no licence was issued for it.`,
    "We are arranging a full refund to your original payment method. This is not yet a confirmation: the refund is finished only when our payment provider confirms it, and your bank can then take a few days to show it. If you have not seen it after that, contact support.",
    `If you still want the product, you can order it again: ${accountUrl(siteUrl, "/products")}`,
  ]);

/**
 * The payment provider CONFIRMED a refund (sent only from the refund ledger's completion, never on request or acceptance). Factual: the
 * amount, the order, and whether licences were withdrawn by it. No policy is stated. No link: the ledger does not know the site address,
 * and the account is named instead.
 */
export const refundCompletedEmail = (r: { orderNumber: string; amountCents: number; currency: string; full: boolean; licencesWithdrawn: boolean }): RenderedEmail =>
  render(`Your refund for order ${r.orderNumber} is complete`, [
    `Our payment provider has confirmed a ${r.full ? "full" : "partial"} refund of ${money(r.amountCents, r.currency)} for order ${r.orderNumber} to your original payment method. Depending on your bank it can take a few days to show.`,
    ...(r.licencesWithdrawn ? ["The licence keys for the refunded items have been withdrawn and are no longer available in your account."] : []),
    "You can see the order and its refund in your account under Orders. If anything looks wrong, contact support.",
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
