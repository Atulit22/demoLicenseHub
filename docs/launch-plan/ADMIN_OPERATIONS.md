# LicenseHub — Admin Operations

The business owner's experience: what the console can do today (code review + admin API verified 2026-11-05),
the full commercial lifecycle the system must support, and the operational procedures needed to run the store without
touching the database.

---

## 1. Lifecycle of one licence (how it must work)

Admin uploads 100 keys for Product A; one customer buys one.

| Step | Required behaviour | Implemented? | Where |
| --- | --- | --- | --- |
| 1. Import | Parse CSV/XLSX, reject duplicates (in file and vs stock), encrypt, record batch provenance & cost. | **Yes** | `admin/licenceImport.ts`, `repositories/adminLicences.ts`, fingerprint UNIQUE |
| 2. Availability | Storefront shows "available" only if active, commercial, priced, authorised, in stock **and commerce open**. | Partly — storefront ignores the commerce switch | `commerce/variant.ts orderability()` |
| 3. Reserve | At order creation, lock N `available` (or lapsed) keys with `FOR UPDATE SKIP LOCKED`, all-or-nothing. | **Yes** | `reservations.ts` |
| 4. Initiate payment | Re-check order + hold under order lock; create payment with server amount; extend hold to 30 min. | **Yes** | `payments.ts startPayment` |
| 5. Verify payment | Signed webhook only; amount/currency must match; event ledger prevents replays. | **Yes** (fake provider) | `processProviderEvent` |
| 6. Complete order | `payment_pending → paid` on a verified payment (nothing else happens: the order waits for staff review). `paid → processing → fulfilled` only when staff approve with an explicit key choice. Status events recorded. | **Yes** | `order.ts`, `licences.ts fulfilOrder` |
| 7. Assign | Staff select the key(s) for every line; each is locked and validated, then `reserved → assigned` with a `LicenceAssignment` row (inventoryId UNIQUE, `assignedBy` = staff id). Payment, webhooks, capture and jobs never assign. Approval without a choice fails with `invalid_choice` (422). | **Yes** (API); admin key-selector UI in progress | `chooseKeysInTransaction`, `assignInTransaction` |
| 8. Deliver | Customer reveals in account → `delivered`, access logged. Three separately tracked emails: automatic payment receipt; **staff-sent welcome** (`POST /api/admin/orders/<id>/welcome-email`, audited); licence-ready queued at approval. | Reveal **yes**; emails **yes** (locally tested; no real SMTP test yet) | `customerLicences.ts`, `orderEmails.ts` |
| 9. Update inventory | Counts derive from statuses (no counter to drift). | **Yes** | queries |
| 10. Record | Order status events, fulfilment events, payment, webhook ledger, admin audit, access log. | **Yes** | multiple tables |

## 2. Console capabilities today

| Area | Can do | Cannot do (gap) |
| --- | --- | --- |
| Sign-in & admins | Password + TOTP MFA, recovery codes, invitations, password reset, session revoke, roles `admin`/`super_admin`, MFA reset by super admin | Invitation/reset emails need a provider (manual link hand-over meanwhile); finer roles (support-only, finance-only) |
| Products | Create/edit/duplicate, promote reference→commercial, demote, families, slug aliases, bulk import with history + rollback | Scheduled publish, rich content editor, image upload pipeline (verify) |
| Publishers, categories, subcategories | CRUD | — |
| Pricing | Set price per variant/currency | Sale/scheduled prices, price history report, discount codes |
| Availability | Manual availability flags | Automatic "out of stock" behaviour tied to storefront messaging |
| Suppliers | Suppliers, mappings, costs, agreement confirmation | Supplier API ordering, auto-restock |
| Licence stock | Import batches, view key status, detail, disable/invalidate, stock levels with low-stock threshold (default 10, per product override) | Low-stock **notifications**; replacement flow; reconciliation report; key rotation |
| Orders | List/filter, detail with timeline, cancel (unpaid), refunds panel (full/partial/line, retry) | Admin key-selector for approval/retry (API exists: `POST /api/fulfilment` with `keys`); resend licence email; manual note on order; export |
| Payments | List | Reconcile against provider; view raw webhook history per payment |
| Customers | List/detail, suspend/reactivate (PATCH) | GDPR export/delete; see support history |
| Dashboard | Counts, paid revenue, inventory alerts panel, recent orders, configuration status | Time-series sales, margin, refunds rate, conversion |
| Audit | Append-only audit log viewer | DB-level immutability |
| Configuration | Shows commerce/payment/tax/email/encryption readiness and reasons | — |

Verified live (admin API, super administrator): dashboard, orders, payments, licences, customers, configuration all
respond with correct RBAC. Admin **pages** in the browser: NEEDS VERIFICATION.

## 3. Admin journey — happy path

| Step | Today |
| --- | --- |
| Log in (with MFA) | Works (API). |
| Add product / promote to commercial | Works. |
| Configure price | Works. |
| Map supplier + confirm agreement | Works. |
| Import licence stock | Works (synthetic keys only until encryption-key escrow is in place). |
| Monitor stock | Dashboard + stock levels page. |
| Customer places order | **Impossible from the storefront today** (no checkout UI). |
| Licence allocated, payment recorded, order completed | Works in tests with the fake provider. |
| Customer receives licence | Reveal works; no email. |

## 4. Failure scenarios — required handling

| Scenario | Current behaviour | Required |
| --- | --- | --- |
| **Stock runs out** | Order creation returns `insufficient_stock`; storefront still says "available" until the next render; low-stock panel. | Storefront marks out of stock; low-stock email at threshold; out-of-stock email at 0; optional "notify me". |
| **Two customers, last key** | SKIP LOCKED → one gets the key, the other `insufficient_stock`. Tested. | UI message (customer side). |
| **Failed import** | Row-level validation report, duplicates rejected, batch not half-written (verify per-row vs all-or-nothing policy in UI). | Clear downloadable error report. |
| **Duplicate keys imported** | Rejected by fingerprint UNIQUE (in file and vs stock). | — (done). |
| **Payment fails** | `payment.failed` → order `failed`; held keys are released to the pool in the same transaction (`persistOrderChange`). Tested. | Customer "payment failed" email + retry path. |
| **Order created, never paid (hold lapses)** | Keys stay `reserved` with a past `reservedUntil` (sweep never scheduled); a new buyer's reserve reuses them, so stock is not lost, but counts/admin views show them as reserved; order stays `pending`. | Schedule the sweep; auto-cancel unpaid `pending` orders after the hold. |
| **Customer abandons payment** | Payment `pending` forever; order `payment_pending` forever. | Stale-payment job queries provider, then fails order + releases keys. |
| **Webhook delivered twice / out of order** | Ledger dedupes; state machine ignores invalid moves. Tested. | — (done). |
| **Paid after order failed (late capture)** | Event **ignored**; money captured, no order, **no alert**. | Exception + automatic refund (policy) + customer email. |
| **Paid, fulfilment fails** | Order paid, `fulfilment=failed`, warning log only. | Exception in inbox, admin alert, "Retry" with a freshly chosen key after restocking, customer "slight delay" email. |
| **Refund requested** | Admin refunds from order page; ledger guarantees ≤ captured; revealed-key policy. | Customer request entry point; credit note; email. |
| **Refund provider error** | Refund `failed` with retry button. | Exception entry + alert. |
| **Cancellation request** | Unpaid: customer/admin cancel. Paid: refund path. | — |
| **Delivered key is defective** | Can disable key; no replacement. | Replacement flow: invalidate key → assign new key to same order item → email. |
| **Chargeback / dispute** | Not modelled. | Dispute webhook → revoke keys, exception, evidence pack. |
| **Inventory discrepancy** | No report. | Nightly reconciliation: every `assigned/delivered` key has an assignment to a paid order item; every fulfilled order item has exactly `quantity` keys; mismatches → exception. |

## 5. The Exceptions inbox (new, central)

One admin page listing everything that needs a human, each with a single primary action:

| Type | Source | Action |
| --- | --- | --- |
| Fulfilment failed | `fulfilOrder` shortage | Restock, then retry with a chosen key |
| Late capture | paid event on failed/cancelled order | Refund (no key is ever assigned to it) |
| Stale payment unresolved | stale-payment job | Mark failed / contact customer |
| Reconciliation mismatch | nightly job | Investigate (links) |
| Refund failed | refund execute/event | Retry refund |
| Webhook rejected | amount/currency mismatch | Investigate with provider |
| Email bounced | provider webhook | Contact customer |
| Dispute opened | provider webhook | Submit evidence |
| Support ticket | customer form | Reply / refund / replace |

## 6. Operational runbooks to write (Phase J10)

1. Daily: check Exceptions inbox, low-stock list, yesterday's reconciliation.
2. Restocking: buy from supplier → import batch with purchase reference and cost → verify counts.
3. Refund handling per policy (revealed vs unrevealed keys).
4. Defective key replacement.
5. Provider outage: switch commerce off (`COMMERCE_ENABLED`), banner, communicate.
6. Suspected fraud: suspend customer, revoke keys, refund, report.
7. Encryption key custody, rotation and restore drill.
8. Database restore (PITR) drill.
9. Admin onboarding/offboarding (invite, MFA, revoke sessions).
10. Incident response and customer communication templates.
