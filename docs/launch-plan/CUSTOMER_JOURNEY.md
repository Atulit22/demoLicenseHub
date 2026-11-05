# LicenseHub — Customer Journey

The complete customer experience: what exists today (verified 2026-11-05), what a professional software-licence store
must provide, and what is missing. Internal inventory, suppliers and allocation are **never** visible to customers;
the customer sees only "available / not available", their order, and their licence.

Status keys follow [CURRENT_STATE_AUDIT](CURRENT_STATE_AUDIT.md).

---

## 1. Target journey (launch scope)

```
Home ─► Discover (browse / search / filter) ─► Product detail ─► Add to basket
   ─► Basket ─► Sign in / register (basket preserved) ─► Checkout (billing address, tax, consent)
   ─► Hosted payment page (3DS) ─► Return page (waiting for confirmation)
   ─► Order confirmed ─► Email "your licence is ready" ─► Account ▸ Licences ▸ Reveal / copy key
   ─► Account ▸ Orders ▸ Invoice PDF ─► Help / Report a problem / Request refund
```

## 2. Stage-by-stage audit

| # | Stage | Today | Verified | Status | Gaps to close |
| --- | --- | --- | --- | --- | --- |
| 1 | **Homepage** | Hero slider, category shelves, brand strip, trust block. | Browser | COMPLETE | Hero headline clipped at ~800 px; trust block has no company/support details; only 2 products are buyable. |
| 2 | **Discovery** | Listing with publisher/category/edition/architecture/availability/platform/type filters, 6 sorts, pagination, header search, mega-nav. | Browser (listing, filters) | COMPLETE | Test fixtures visible in filters; "Reference listing" dominates — at launch hide or de-emphasise non-orderable items by default. Search: NEEDS VERIFICATION. |
| 3 | **Product detail** | Variants, licence type/term/platform/region, price excl. VAT, Add to basket, compare, wishlist. | Partial | COMPLETE | Show: delivery method ("instant in your account"), activation instructions, system requirements, refund eligibility summary, VAT-inclusive price for B2C. Unknown slug returns 200 (soft 404). |
| 4 | **Add to basket** | Client-side, `localStorage`. "Add" shown even when server commerce is disabled. | Browser | PARTIALLY COMPLETE | Sync to server cart (`/api/cart`); reflect real orderability; quantity limits; stock-out message at add time. |
| 5 | **Basket** | Drawer + totals excl. VAT. | Browser | PARTIALLY COMPLETE | Server re-check (`/api/cart/check`) with price-changed / unavailable lines highlighted. |
| 6 | **Sign-in at checkout** | Login/register pages exist; server cart merges on sign-in. | Not in browser | NEEDS VERIFICATION | Redirect back to checkout with basket intact; verified-email requirement before paying. |
| 7 | **Checkout** | Summary only; **"Place order" permanently disabled**. | Browser | NOT STARTED | Billing address (saved addresses), country → tax preview, VAT-inclusive total, terms + withdrawal-right acknowledgement checkboxes, idempotent submit, clear errors for `price_changed` / `insufficient_stock` / `tax_unavailable`. |
| 8 | **Payment** | API + fake provider only. | Tests | BLOCKED | Real hosted page; return/cancel URLs exist in code (`/checkout?paid=1`) but no page handles them. |
| 9 | **Confirmation** | None. | – | NOT STARTED | `/checkout/return?order=…` polls order status: *processing* → *ready* → link to licences; *failed* → retry payment; *still pending after N min* → "we'll email you". |
| 10 | **Delivery** | Key revealed in account (owner-only, rate-limited, logged, marks key delivered). No email. | Tests | PARTIALLY COMPLETE | "Licence ready" email with sign-in link (no key in email); licence library across orders; copy button; activation guide link. |
| 11 | **Account** | Profile, addresses, password, orders with refund state, licence reveal, cancel unpaid order. | Tests | NEEDS VERIFICATION (browser) | Licence library, invoice download, account deletion/export, sessions list. |
| 12 | **Invoices** | None. | – | NOT STARTED | Sequential invoice numbers, PDF, credit notes on refund (unless merchant-of-record). |
| 13 | **Cancellation** | Customer can cancel own unpaid order; paid orders show "contact support". | Tests | COMPLETE (unpaid) | A working support path for paid orders. |
| 14 | **Refund / problem** | None customer-side. | – | NOT STARTED | "Report a problem / request refund" per order line → ticket → admin decision → refund or replacement → email. |
| 15 | **Support** | Static help centre (licence types, regions, availability, VAT, basket). `/contact` 404. | Browser | NOT STARTED | Contact form/ticket, support email, expected response time, activation troubleshooting articles. |
| 16 | **Legal & trust** | `/terms`, `/privacy`, `/refund-policy` 404; company details null. | Browser | NOT STARTED | All legal pages, imprint/company info, cookie notice, payment logos, secure-checkout statement. |

## 3. Broken journeys today

1. **Product → purchase is impossible.** Basket never reaches the server; "Place order" is disabled.
2. **Forgot password in production** silently sends nothing (no email provider) — the customer is locked out.
3. **New registrations cannot verify** their email in production.
4. **"Contact support for a refund"** points to a support channel that does not exist.
5. **Provider return URL** (`/checkout?paid=1`) lands on the read-only summary, which would still say "ordering is not open".

## 4. Friction and confusion

- 49 of 51 listed products cannot be bought; the "Reference listing" label is honest but makes the store feel empty.
- Prices are shown excluding VAT to consumers; EU B2C buyers expect VAT-inclusive prices.
- The basket says "stays saved on this device" — it will not follow the customer to another device or after sign-in
  until it is server-backed.
- No delivery promise ("instant", "within 15 minutes") anywhere.

## 5. Error and edge states the UI must handle

| Situation | Server behaviour (exists) | Required UI |
| --- | --- | --- |
| Price changed since added | `POST /api/orders` → 409 `price_changed` | Show old→new price, ask to confirm. |
| Last key taken by someone else | 409 `insufficient_stock`; nothing reserved | "Just sold out" on that line; let them remove it. |
| Tax not configured / country unsupported | 503 `tax_misconfigured` / 422 `tax_unavailable` | "We can't sell to this country yet". |
| Reservation expired before paying | 409 `reservation_unavailable` | "Your reservation timed out — start checkout again" (one click re-creates order). |
| Double-click "Pay" | Same Idempotency-Key → same payment | Disable button while in flight; keep key per attempt. |
| Customer closes browser on provider page | Payment stays pending; keys held 30 min | Confirmation email when webhook arrives; stale-payment job (missing) resolves the rest. |
| Payment declined | `payment.failed` → order failed, keys released in the same transaction | "Payment failed" page with retry → new order. |
| Paid but fulfilment failed (stock) | Order paid, fulfilment failed | Customer sees "Preparing your licence"; operator alerted; SLA email. |
| Reveal rate-limited | 429 | "Too many requests, wait a minute". |
| Signed out mid-checkout | 401 | Sign-in modal preserving basket. |

## 6. Support scenarios that must have a path at launch

1. Key does not activate → report problem → replacement key (Phase D3) or refund.
2. Bought the wrong edition, key not revealed → refund (policy-dependent, `REFUND_REVEALED_KEYS`).
3. Bought the wrong edition, key revealed → refund only if policy allows; otherwise explanation.
4. Charged but no order visible → support looks up by payment reference (admin payments page).
5. Didn't receive email → licence is always in account; resend button.
6. Lost access to email → account recovery via support (manual identity check).

## 7. Requirements summary (customer side)

- **Must (launch):** server basket, checkout, payment redirect, return/confirmation, transactional emails, licence
  library, invoice download (or provider receipt if merchant-of-record), report-a-problem, contact, legal pages,
  VAT display, verified email before payment, accessible forms.
- **Should (soon after):** guest checkout via magic link, saved payment methods via provider, "notify me" for stock-outs,
  order search, activation guides per product.
- **Could:** reviews, bundles builder, multi-currency, loyalty/discounts.
