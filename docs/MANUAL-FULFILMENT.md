# Tresbizz order workflow: manual fulfilment, team notification, catalogue

Tresbizz cannot pre-load licence keys for every product. A paid order therefore waits for the team, who obtain the licence, **email it to the
customer themselves**, and then record that here. Nothing in the system stores, reads or sends a licence key for these orders.

## The flow

| # | Step | Who | What happens |
|---|---|---|---|
| 1 | Checkout | customer | Picks a product, signs in, enters billing details, may type **notes or requirements** (max 1000 characters, stored on the order, shown to staff only), accepts the terms and pays (Stripe or PayPal). |
| 2 | Payment confirmed | system | The provider's signed event marks the order `paid` and numbers the invoice, **in one transaction**. In the same transaction two emails are queued (see below). The order stays `fulfilment: unfulfilled`. |
| 3 | Team notification | system | One message to `Sales@tresbizztech.com` (override: `ORDER_NOTIFY_EMAIL`). Dedupe key `team-order:<orderId>`: webhook retries, the capture route and the reconciliation job all produce exactly **one**. Sent only when an order really became paid (an unpaid, failed or cancelled order sends nothing). |
| 4 | Customer confirmation | system | A separate message to the customer: order details, payment information, invoice number and where to download the PDF. **No licence key.** It says the team will email the licence. |
| 5 | Review and delivery | team | Admin > Orders > the order > **Manual fulfilment** panel. Get the key, email it to the customer, handle activation if needed. |
| 6 | Record it | team | Save an internal note, answer "was activation required?", optionally **Start processing**, then **Mark as fulfilled** (needs the delivery tick *and* the activation answer). |
| 7 | Fulfilment notice | system | Recording the delivery queues one short message to the customer (template `order_fulfilled`, dedupe key `order-fulfilled:<orderId>`, same transaction as the status change): "your order is complete; our team sent your licence details in a separate email". **No licence key.** A repeated click sends nothing more. |

Payment never fulfils an order. Only `POST /api/admin/orders/<id>/manual-fulfilment` (permission `orders:manage`) can, and it refuses an unpaid order.

## Products with no confirmed price or out of stock

A product that cannot be ordered online (no price, out of stock, or its supplier agreement not yet confirmed) shows **Request a quotation**. It opens `/account/support/new?quote=<name>&ref=<product id>` with the subject and a message template prefilled; the customer sends it as an ordinary support ticket, which the team answers in Admin > Support. Ticket alerts go to `SUPPORT_ALERT_EMAIL`, else `OPS_ALERT_EMAIL`: **set `SUPPORT_ALERT_EMAIL=Sales@tresbizztech.com`** or nobody is emailed (the ticket still appears in Admin > Support).

## Statuses the team sees

Derived from the real order/payment/fulfilment state (`orderStatusLabel` in `src/lib/admin/format.ts`); nothing is stored under these names.

| Label | Underlying state |
|---|---|
| Pending payment | `pending` / `payment_pending` |
| Awaiting manual fulfilment | `paid`, fulfilment `unfulfilled` (this is "Paid" and waiting for the team) |
| Processing | `processing` |
| Fulfilled | `fulfilled` / `completed` |
| Cancelled / Failed | `cancelled` / `failed` |
| Refund requested | a refund for the order is `requested` or `processing` |
| Refunded / Partially refunded | `refunded` / `partially_refunded` |

The orders list links to "orders awaiting manual fulfilment" (`/admin/orders?payment=paid&fulfilment=unfulfilled`).

## What the team notification contains

Order ID and number, order date (UTC), customer name and email, each purchased product with quantity and unit/line price, subtotal, discount, VAT,
total, currency, payment status and provider reference, invoice number, the customer's own notes (quoted, HTML-escaped), and a link to the order in the admin.

## What is recorded on the order

`fulfilmentNote` (internal, never shown to the customer), `activationRequired` (null = not recorded), `fulfilledAt`, `fulfilledBy` (`admin:<id>`), plus
the append-only audit log (`order.fulfilment_note`, `order.processing`, `order.fulfil_manual`) and a `FulfilmentEvent` (`order_fulfilled`, `manual: true`).
Never type a licence key into the note.

## Products that do have stored keys

The older key-inventory path (`Select keys and approve`, `repositories/licences.ts fulfilOrder`) is unchanged and still works for a product that has
inventory rows. A product with **no** inventory rows has nothing to reserve, so checkout and payment no longer require a held key for it
(`lockAndCheckHold`); a product that has inventory but lost its hold is still refused.

## Catalogue (from the client PDF)

Source: pages 3 and 4 of `Tresbizz Technologies - Company Profile & Product Directory (2).pdf`, transcribed into `data/catalogue/tresbizz/pdf-catalogue.json`
(20 products: 19 priced, Windows 10 Professional Media Pack out of stock with no price). `src/server/repositories/tresbizzCatalogue.test.ts` holds the
PDF's figures typed independently and fails if the data file differs.

```
npm run db:seed-tresbizz -- --dry-run                     # print the plan, needs no database
npm run db:seed-tresbizz                                   # create missing products and prices (existing rows are left as admins set them)
npm run db:seed-tresbizz -- --refresh-prices               # re-apply the document's prices/availability to existing products
npm run db:seed-tresbizz -- --confirm-resale-agreement     # ALSO confirm the supplier agreement (only when it is on file)
```

* **Currency.** AED (the list price) and USD (the document's equivalent) are both stored per product. The shop sells in **one** currency, set by
  `NEXT_PUBLIC_STORE_CURRENCY` (build time; production = `USD` in `netlify.toml`) so a cart, order, invoice and payment never mix currencies. USD was chosen
  because Stripe and PayPal both accept it and PayPal does not accept AED. To sell in AED (Stripe only) change that one value and rebuild.
* **VAT.** Prices exclude VAT. The PDF says 5% VAT applies to customers within the UAE. The rate charged comes from `TAX_RULES_JSON`, e.g.
  `[{"id":"ae-standard","country":"AE","taxClass":"standard","rateBps":500}]`; every product is class `standard`. A country with no rule cannot check out
  (no rate is guessed); the owner decides which other countries to sell to and at what rate.
* **Sellability gate.** The seed creates the supplier `Tresbizz Technologies (manual sourcing)` with `agreementConfirmed = false`. Nothing is
  orderable until the owner confirms it (Admin > Suppliers) or runs the seed with `--confirm-resale-agreement`.
* **Not invented.** No SKU, no "perpetual/lifetime" claim for "Digital License" items, no price for the Media Pack, no terms beyond the PDF.
  "Also available on request" brands are not listed as products.

## Environment variables

| Variable | Purpose |
|---|---|
| `ORDER_NOTIFY_EMAIL` | Team mailbox. Optional; default `Sales@tresbizztech.com`. A malformed value is logged and ignored. |
| `NEXT_PUBLIC_STORE_CURRENCY` | Shop currency (`AED`, `USD`, `EUR`). Build time. |
| `SMTP_URL`, `MAIL_FROM` | **Required for any email to leave the building.** Without them both messages wait in the outbox. Credentials only here, never in code. |
| `TAX_RULES_JSON` | VAT rules (see above). |
| `DATABASE_URL`, `ENCRYPTION_KEY`, `JOBS_SECRET`, `PAYMENT_*`, `PAYPAL_*` | As in `.env.example`. |

Rollback of the schema change: see the comment in `prisma/migrations/20261214000000_manual_fulfilment_fields/migration.sql`.
