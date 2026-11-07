// Renders an InvoiceDocument as a one-or-more-page A4 PDF with pdf-lib (pure JavaScript, standard Helvetica, no external assets).
// Only the stored figures are printed: nothing is recomputed from today's catalogue. Text that the standard font cannot encode is replaced
// rather than dropped, so a product name in another script still appears (as "?") instead of failing the whole document.

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { InvoiceDocument } from "../repositories/business";

const A4: [number, number] = [595.28, 841.89];
const M = 48; // margin
const INK = rgb(0.1, 0.12, 0.16);
const MUTED = rgb(0.42, 0.45, 0.5);
const LINE = rgb(0.85, 0.87, 0.9);

/** WinAnsi-safe text: common typography mapped, anything else outside Latin-1 (+ €) becomes "?". */
export function pdfSafe(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/…/g, "...")
    .replace(/[\r\t]/g, " ")
    .replace(/[^\n -~ -ÿ€]/g, "?");
}

export function money(cents: number, currency: string): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const amount = `${Math.trunc(abs / 100).toLocaleString("en-GB")}.${String(abs % 100).padStart(2, "0")}`;
  return currency === "EUR" ? `${sign}€${amount}` : `${sign}${amount} ${currency}`;
}
const pct = (bps: number) => `${Math.trunc(bps / 100)}${bps % 100 ? `.${String(bps % 100).padStart(2, "0").replace(/0$/, "")}` : ""}%`;
const day = (d: Date) => d.toISOString().slice(0, 10);

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of pdfSafe(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) line = next;
      else {
        if (line) out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

export async function renderInvoicePdf(doc: InvoiceDocument): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Invoice ${doc.number}`);
  pdf.setCreator("LicenseHub");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page: PDFPage = pdf.addPage(A4);
  let y = A4[1] - M;
  const text = (s: string, x: number, size = 9, f = font, color = INK) => page.drawText(pdfSafe(s), { x, y, size, font: f, color });
  const right = (s: string, xRight: number, size = 9, f = font, color = INK) => page.drawText(pdfSafe(s), { x: xRight - f.widthOfTextAtSize(pdfSafe(s), size), y, size, font: f, color });
  const rule = () => page.drawLine({ start: { x: M, y: y + 4 }, end: { x: A4[0] - M, y: y + 4 }, thickness: 0.6, color: LINE });
  const ensure = (h: number) => {
    if (y - h < M + 40) {
      page = pdf.addPage(A4);
      y = A4[1] - M;
    }
  };

  // header
  const s = doc.seller;
  const sellerName = s.legalName ?? s.tradingName ?? "Seller details not configured";
  text(sellerName, M, 14, bold);
  right("INVOICE", A4[0] - M, 18, bold);
  y -= 16;
  const sellerLines = [s.tradingName && s.legalName && s.tradingName !== s.legalName ? `Trading as ${s.tradingName}` : null, ...(s.address ? s.address.split("\n") : []), s.registrationNo ? `Registration: ${s.registrationNo}` : null, s.vatId ? `VAT: ${s.vatId}` : null, s.supportEmail].filter((l): l is string => Boolean(l));
  const metaLines: [string, string][] = [["Invoice number", doc.number], ["Invoice date", day(doc.issuedAt)], ["Order", doc.order.orderNumber], ...(doc.order.placedAt ? [["Order date", day(doc.order.placedAt)] as [string, string]] : [])];
  const startY = y;
  for (const l of sellerLines) {
    text(l, M, 9, font, MUTED);
    y -= 12;
  }
  const afterSeller = y;
  y = startY;
  for (const [k, v] of metaLines) {
    right(`${k}: ${v}`, A4[0] - M, 9);
    y -= 12;
  }
  y = Math.min(afterSeller, y) - 14;

  // bill to
  const b = doc.order.billingAddress;
  text("Bill to", M, 8, bold, MUTED);
  y -= 12;
  for (const l of [b.name, b.company, b.line1, b.line2, [b.postalCode, b.city].filter(Boolean).join(" "), b.region, b.countryCode, b.vatId ? `VAT: ${b.vatId}` : null, doc.order.customerEmail].filter((l): l is string => Boolean(l))) {
    text(l, M, 9);
    y -= 12;
  }
  y -= 14;

  // lines
  const cols = { desc: M, qty: 330, unit: 395, tax: 455, total: A4[0] - M };
  text("Description", cols.desc, 8, bold, MUTED);
  right("Qty", cols.qty + 20, 8, bold, MUTED);
  right("Unit price", cols.unit + 45, 8, bold, MUTED);
  right("Tax", cols.tax + 40, 8, bold, MUTED);
  right("Amount", cols.total, 8, bold, MUTED);
  y -= 6;
  rule();
  y -= 10;
  const cur = doc.order.currency;
  for (const it of doc.order.items) {
    const desc = wrap([it.productName, it.variantLabel].filter(Boolean).join(" - "), font, 9, cols.qty - cols.desc - 30);
    ensure(desc.length * 12 + (it.discountCents ? 12 : 0) + 8);
    right(String(it.quantity), cols.qty + 20);
    right(money(it.unitPriceCents, cur), cols.unit + 45);
    right(`${pct(it.taxRateBps)} ${money(it.taxCents, cur)}`, cols.tax + 40);
    right(money(it.totalCents, cur), cols.total);
    for (const [i, l] of desc.entries()) {
      text(l, cols.desc, 9, i === 0 ? font : font);
      y -= 12;
    }
    if (it.sku) {
      text(`SKU ${it.sku}`, cols.desc, 8, font, MUTED);
      y -= 11;
    }
    if (it.discountCents) {
      text(`Discount -${money(it.discountCents, cur)}`, cols.desc, 8, font, MUTED);
      y -= 11;
    }
    y -= 4;
  }
  rule();
  y -= 12;

  // totals
  ensure(90);
  const tot = (label: string, value: string, strong = false) => {
    right(label, cols.tax + 40, 9, strong ? bold : font, strong ? INK : MUTED);
    right(value, cols.total, 9, strong ? bold : font);
    y -= 13;
  };
  tot("Subtotal", money(doc.order.subtotalCents, cur));
  if (doc.order.discountCents) tot(`Discount${doc.order.couponCode ? ` (${doc.order.couponCode})` : ""}`, `-${money(doc.order.discountCents, cur)}`);
  tot("Tax", money(doc.order.taxCents, cur));
  tot("Total", money(doc.order.totalCents, cur), true);
  const paid = doc.payments.reduce((n, p) => n + p.amountCents, 0);
  if (paid) tot("Paid", money(paid, cur));
  const refunded = doc.refunds.reduce((n, r) => n + r.amountCents, 0);
  if (refunded) tot("Refunded", `-${money(refunded, cur)}`);

  // footer
  y -= 16;
  ensure(60);
  const notes = [
    "Licence keys are delivered digitally to your LicenseHub account and are not printed on this invoice.",
    ...(refunded ? [`Refunds totalling ${money(refunded, cur)} have been made against this invoice.`] : []),
    ...(s.invoiceFooter ? [s.invoiceFooter] : []),
  ];
  for (const n of notes) for (const l of wrap(n, font, 8, A4[0] - 2 * M)) {
    ensure(12);
    text(l, M, 8, font, MUTED);
    y -= 11;
  }
  for (const [i, p] of pdf.getPages().entries()) p.drawText(`${pdfSafe(doc.number)} - page ${i + 1} of ${pdf.getPageCount()}`, { x: M, y: M - 20, size: 7, font, color: MUTED });
  return pdf.save();
}
