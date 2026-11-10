> **History, not current status.** Superseded by [docs/LAUNCH-ROADMAP.md](docs/LAUNCH-ROADMAP.md); this file's scope disagrees with the backlog and was not kept in step with the code.

# LicenseHub — Full Product Roadmap

> **Product:** LicenseHub — Software Licence Marketplace & Commerce Platform
>
> **Objective:** Build LicenseHub into a complete, production-grade digital software licence marketplace that a real business can operate end-to-end without developer intervention.
>
> **Product principle:** LicenseHub is not just a storefront. It is a complete commerce, inventory, fulfilment, customer-support and business-operations platform.

> **Revision (2026-10-30):** Reconciled against the `licensehub-demo` codebase (Prisma schema, `docs/PRODUCTION-COMMERCE-CHECKLIST.md`). Original kept as `roadmap.original.md`. Main changes:
>
> 1. Added **Step 0 — Business gating** (reseller rights, payment-provider acceptance, VAT model, consumer-law policy). These can kill or reshape the product, so they come before more build work, not at launch.
> 2. **Tax/VAT, basic fraud controls, EU withdrawal-right consent, admin MFA and encryption-key management promoted to P0.** The old priority list contradicted itself (VAT was "P0 before real sales" in §15 but P1 in §59; fraud had no P0 entry at all).
> 3. **Milestones reordered** so real licence keys are not loaded before backups, key management and security hardening exist, and transactional email ships with fulfilment (licence delivery depends on it).
> 4. **States and roles aligned with the code**, which already uses richer product/order states, a separate fulfilment status, and a family → variant product model.
> 5. **New sections:** delivery types (§10a), defective keys & replacements (§11a), encryption key management (§10b), EU consumer law (§50a), data protection (§50b), accessibility (§50c), and exit criteria per milestone (§62).
> 6. **"Current foundation" corrected** — much more already exists than the original listed (customer auth, cart, orders, payments schema, webhook idempotency, reveal logging, suppliers).

---

# 1. Product Vision

LicenseHub should allow a business to:

1. Acquire legitimate software licences from approved suppliers.
2. Add products and inventory without touching source code.
3. Publish products on the storefront.
4. Accept customers and orders.
5. Process payments securely.
6. Automatically allocate licence inventory.
7. Deliver licences immediately after verified payment.
8. Let customers access their purchases.
9. Handle refunds, disputes and support.
10. Monitor sales, inventory and profitability.
11. Manage staff and permissions.
12. Maintain a complete audit trail.
13. Operate safely at production scale.

The final system should behave like a real digital-commerce platform, not a demo catalogue.

---

# 2. Product Scope

LicenseHub consists of these major systems:

```text
                         LICENSEHUB
                             |
        +--------------------+--------------------+
        |                    |                    |
     STOREFRONT            ADMIN              CUSTOMER
        |                    |                    |
        |              Operations             Account
        |              Inventory              Orders
        |              Commerce               Licences
        |              Analytics              Support
        |                    |
        +--------------------+--------------------+
                             |
                         PostgreSQL
                             |
        +--------------------+--------------------+
        |                    |                    |
      Orders              Inventory           Payments
        |                    |                    |
      Emails             Suppliers          Fulfilment
```

---

# 3. Current Technology Foundation

Current known stack:

- Next.js 16
- App Router
- TypeScript
- Tailwind CSS v4
- Prisma
- PostgreSQL
- Existing admin console
- Existing permission system
- Database-backed sessions
- CSRF protection
- Append-only audit log
- AES-encrypted licence keys
- Licence-key fingerprinting
- Existing licence import
- Existing product/category/publisher administration
- Existing commerce foundations
- Existing inventory page
- Existing storefront
- Existing search/filter/sorting
- 270/270 catalogue tests passing
- Lint passing
- Build passing when the required database is available

Verified in the schema and routes, and previously missing from this list:

| Area | Exists today | Still missing |
|---|---|---|
| Product model | `ProductFamily` → `ProductVariant`, slug aliases, relations, `VariantPrice`, `CatalogueOrigin` (reference vs commercial) | Nothing for the source of truth: PostgreSQL is the storefront's runtime source (§5, verified 2026-10-30) |
| Customers | Registration, sign-in/out, server sessions, email verification, password reset | Rate limits for verify-email / resend-verification / customer password change and per-account lockout (login, register, forgot/reset password, admin login, payment and reveal are limited), MFA, real email provider (the sender only carries auth tokens and drops messages in production) |
| Admin | `admin` / `super_admin` roles, code-defined permissions, append-only `AdminAuditLog` with DB trigger | Finer roles (§35), admin MFA, DB role without DELETE on audit table |
| Commerce | `Cart`, `Order`, `OrderItem`, `OrderStatusEvent`, `Payment`, `PaymentWebhookEvent` (unique per event = replay protection), persistence adapters tested on PostgreSQL but switched off | Real payment provider, invoices, refunds |
| Inventory | `LicenceInventory` with reservation expiry, `LicenceAssignment` (`inventoryId @unique` → one key can't be assigned twice) | Import pipeline at scale, reservation-expiry job scheduled |
| Delivery | `LicenceAccessLog` (every reveal and refused reveal), customer reveal rate limiting | Email delivery, revocation UX |
| Suppliers | `Supplier`, `SupplierProduct`, `SupplierCost`, `SupplierAvailability`, admin supplier mapping | Purchase records, defective-key claims |
| Tax | `TaxClass` on variants (currently `unknown`, which blocks orders), `TAX_RULES_JSON` | Real rules, OSS, invoices |

The existing architecture must be inspected and extended rather than unnecessarily rewritten. Where this roadmap and the code disagree on naming (states, roles), the code wins unless a migration is justified.

---

# 4. Product Requirements

## 4.1 Storefront

The customer-facing website must provide:

- Homepage
- Product catalogue
- Product detail pages
- Categories
- Publishers
- Search
- Filters
- Sorting
- Pagination
- Product availability
- Pricing
- Product comparison where useful
- Related products
- Featured products
- Deals/promotions
- Wishlist
- Cart
- Checkout
- Customer account
- Orders
- Licence access
- Support
- Reviews
- Legal pages
- Contact
- Responsive/mobile experience

---

# 5. Catalogue Source of Truth

## Priority: P0

Current known issue:

**Resolved (verified 2026-10-30):** the storefront reads PostgreSQL (`lib/catalogue/source.ts` → `server/repositories/storefrontCatalogue.ts`) with no file fallback; `data/catalogue/approved/*.json` is only the seed/import source. An admin edit is visible on the next request (`storefront.integration.ts`). The text below is kept as the target architecture.

Target:

```text
                    PostgreSQL
                        |
             +----------+----------+
             |                     |
           ADMIN                STOREFRONT
             |                     |
             +------ PRODUCTS -----+
                        |
                 Categories
                 Publishers
                 Pricing
                 Inventory
                 Orders
```

## Requirements

- PostgreSQL is authoritative.
- Storefront reads database-backed products.
- Admin edits are reflected on storefront.
- Product status controls visibility.
- No duplicate commercial catalogue source.
- Existing URLs/slugs are preserved.
- No public query can access licence secrets.

---

# 6. Product Management

## Priority: P0

Admin must be able to create and manage products.

### Product fields

- Name
- SKU
- Slug
- Publisher
- Category
- Product type
- Description
- Short description
- Platform
- Region
- Licence type
- Duration
- Activation method
- Compatibility
- System requirements
- Images
- Gallery
- Price
- Currency
- Cost price where applicable
- Tax/VAT configuration
- Product status
- SEO title
- SEO description
- Delivery instructions
- Delivery type (see §10a)
- Activation/redemption URL
- Region restriction and the customer-facing region warning text
- Maximum quantity per order
- Supplier reference
- Internal notes

Note: the code models a **product family** (name, publisher, description, images) with **variants** (edition, platform, region, term, price, stock). Fields above belong on whichever level they vary on — price, region, licence type, duration and inventory are per-variant.

### Product states

Use the states already in the schema:

```text
draft            → being edited, not visible
pending_review   → ready, awaiting a second person (optional four-eyes check)
active           → visible and sellable
inactive         → hidden temporarily (e.g. supplier issue), can return
discontinued     → permanently retired; kept for order history and old URLs
```

A product can be `active` but `out_of_stock` — visibility (status) and availability (`AvailabilityStatus`) are separate.

### Requirements

- Create
- Edit
- Publish
- Unpublish
- Archive
- Restore
- Duplicate product
- Preview
- Search
- Filter
- Sort
- Pagination
- Safe deletion where possible
- Audit changes

Historical order data must never be broken by catalogue edits.

---

# 7. Bulk Product Management

## Priority: P0

The client must not create products individually when importing large catalogues.

### Workflow

```text
CSV/XLSX
   ↓
Upload
   ↓
Column mapping
   ↓
Validation
   ↓
Duplicate detection
   ↓
Preview
   ↓
Confirm
   ↓
Transaction
   ↓
Import report
```

### Features

- CSV import
- XLSX import
- Column mapping
- Product templates
- Validation
- Duplicate detection
- SKU detection
- Slug detection
- Publisher matching
- Category matching
- Price validation
- Region validation
- Image references
- Import preview
- Import history
- Error report
- Rollback strategy
- Import permissions

---

# 8. Publishers

Admin must be able to manage:

- Publisher name
- Logo
- Description
- Slug
- Website
- SEO
- Status
- Product relationships

Requirements:

- Create
- Edit
- Archive where appropriate
- Prevent unsafe deletion
- Audit changes
- Public publisher pages

---

# 9. Categories

Support:

- Create
- Edit
- Archive
- Restore
- Ordering
- Parent/child categories if required
- SEO
- Product counts
- Safe deletion
- Audit history

---

# 10. Licence Inventory

## Priority: P0

Licence inventory is one of the most critical systems.

### States

Use the existing architecture unless a justified migration is required:

```text
AVAILABLE
RESERVED
ASSIGNED
DELIVERED
REVOKED
INVALID
```

### Admin features

- Inventory dashboard
- Product stock counts
- Available count
- Reserved count
- Assigned count
- Delivered count
- Revoked count
- Invalid count
- Low-stock alerts
- Inventory history
- Import history
- Secure key detail
- Masked display
- Revoke/disable
- Audit trail

### Security

- Keys encrypted at rest.
- Keys fingerprinted for duplicate detection.
- Raw keys never appear in logs.
- Raw keys never appear in storefront queries.
- Raw keys never appear in analytics.
- Sensitive actions require authorization.
- Key access must be audited.

---

# 10a. Delivery Types

## Priority: P0 (decide before checkout design)

Not every "licence" is a single key string. The product must declare how it is fulfilled:

| Type | Example | Fulfilment |
|---|---|---|
| `key` | Windows / Office product key | Automatic from inventory |
| `key_with_download` | Key + installer link | Automatic; link is product-level, key is per-unit |
| `multi_part` | Serial + activation code, username + password | Automatic; inventory stores a structured secret |
| `redeem_code` | Code redeemed on publisher portal | Automatic |
| `account_provisioned` | Subscription seat created on a reseller/partner portal | Manual or supplier API; order waits in `processing` |
| `manual` | Anything needing staff action | Manual queue with SLA and alerting |

Rules:

- Checkout must show the expected delivery time per type ("instant" vs "within X hours").
- Manual types must not block automatic items in the same order — support partial fulfilment.
- Inventory import must validate against the type's secret format.

---

# 10b. Encryption Key Management

## Priority: P0 — before any real licence key is imported

Every licence key is encrypted with `ENCRYPTION_KEY`. **If that key is lost, the entire inventory is lost; if it leaks, every key is exposed.** This is the single most important secret in the system.

Requirements:

- Store in the host's secret manager / KMS, never in the repo or `.env` files on shared machines.
- Separate keys per environment (local / staging / production).
- Escrowed backup of the encryption key held **separately** from database backups (a DB backup plus its key in the same place is a full breach).
- Rotation procedure using the versioned ciphertext format (`v1` → `v2`): new writes use the new key, a background job re-encrypts old rows, old key retired after verification.
- Fingerprint HMAC key handled with the same care (rotating it requires recomputing all fingerprints).
- A documented, rehearsed restore: fresh database + backup + escrowed key → keys decrypt correctly.
- Alert on any decrypt failure in production.

---

# 11. Bulk Licence Import

## Priority: P0

The client should be able to import thousands of keys.

Example:

```text
Supplier
   ↓
10,000 licence keys
   ↓
CSV/TXT/XLSX
   ↓
LicenseHub
   ↓
Validate
   ↓
Preview
   ↓
Import
   ↓
10,000 inventory records
```

### Import validation

Detect:

- Empty rows
- Invalid format
- Duplicate keys
- Existing keys
- Invalid product
- Invalid region
- Invalid metadata
- Unsupported file
- Oversized file

### Import report

Show:

- Total rows
- Valid
- Invalid
- Duplicate
- Already existing
- Imported
- Failed

Never silently partially import data.

Also record per batch: supplier, purchase reference, acquisition cost, currency, import date and the admin who imported it. This is the provenance used for defective-key claims (§11a), chargeback evidence and profitability.

---

# 11a. Defective Keys & Replacements

## Priority: P0 (operational reality from day one)

In this market a share of keys will be reported as "already used", "wrong region" or "invalid". Without a workflow, staff will handle this ad hoc and inventory/accounting will drift.

```text
Customer reports key not working
      ↓
Support ticket linked to order item + assignment
      ↓
Staff checks (region mismatch? user error? genuinely invalid?)
      ↓
Invalid → mark inventory `invalid`, assign replacement key (new assignment, audited)
      ↓
Supplier claim / RMA recorded against the batch
      ↓
Customer notified, replacement delivered
      ↓
No replacement stock → refund path (§26)
```

Requirements:

- One-click "replace key" for authorised staff; the old key is never re-sold.
- Replacement count per customer tracked (abuse signal, §49).
- Defect rate per supplier and per batch reported (feeds supplier performance, §12).
- Customer-side "report a problem" on the licence view, pre-filled with the order item.

---

# 12. Supplier Management

## Priority: P1

A real business needs supplier operations.

### Supplier entity

- Supplier name
- Contact
- Website
- Account/reference
- Status
- Internal notes
- Payment terms
- Currency
- Supplier SKU mappings

### Supplier operations

- Supplier catalogue imports
- Supplier inventory imports
- Purchase records
- Cost tracking
- Inventory provenance
- Supplier-product mapping
- Supplier performance
- Optional supplier API integration

Future:

- Automated supplier feeds
- API synchronisation
- Stock synchronisation
- Cost synchronisation

---

# 13. Pricing Engine

## Priority: P0

Pricing must be server-controlled.

Support:

- Base price
- Currency
- Cost price
- Margin
- Sale price
- Compare-at price
- Scheduled pricing
- Product-level discounts
- Category discounts
- Coupon discounts
- Region-based pricing if required
- Tax/VAT

Never trust a price sent by the browser.

The server must calculate the final price.

EU pricing rules that affect this engine:

- **B2C prices must be displayed VAT-inclusive** (Price Indication Directive). Storing prices ex-VAT (as the code does) is fine; the storefront must show the gross price for the customer's country.
- **Omnibus Directive:** any "was" / compare-at price shown alongside a discount must be the **lowest price in the previous 30 days**. Keep a price history per variant so this is computed, not typed in by staff.
- Price changes must not alter orders already created (snapshot on the order).

---

# 14. Currency

## Priority: P1

Client currently intends to price products in EUR.

Architecture should support:

- EUR
- Additional currencies later
- Currency formatting
- Currency-aware pricing
- Exchange-rate strategy if multiple currencies are introduced
- Currency snapshots on orders

Order currency must never change after the order is created.

---

# 15. Tax / VAT

## Priority: P0 before real sales

Determine actual business requirements with the client/accountant.

Support architecture for:

- Customer country
- Billing country
- VAT number where applicable
- Tax rate
- Tax amount
- Tax-inclusive/exclusive pricing
- Tax snapshot on order
- Invoices

Do not invent tax rules in application code without business/legal confirmation.

Questions to settle with the accountant (Step 0), because they change the data model:

- Electronically delivered licences are normally treated as **electronically supplied services**: B2C VAT at the **customer's country rate**, typically reported through the **EU OSS** scheme.
- Customer location usually needs **two non-conflicting pieces of evidence** (e.g. billing country + card issuing country or IP country). Store both on the order.
- **B2B reverse charge:** validate VAT IDs (VIES) at checkout and store the validation result and timestamp.
- **Invoices:** sequential, gap-free numbering per legal entity; immutable once issued; credit notes for refunds (not edits). Invoices are needed at launch, not in the B2B phase.
- Second-hand licences (`second_hand` licence type) may have different treatment — confirm.

Every variant currently has `taxClass = unknown`, which blocks ordering. That is the correct safe default; leave it until rules are confirmed.

---

# 16. Customer Accounts

## Priority: P0

Customer features:

- Registration
- Login
- Logout
- Email verification
- Password reset
- Secure sessions
- Profile
- Order history
- Licence history
- Licence access
- Support tickets
- Wishlist
- Account deletion
- Privacy controls

Security:

- Password hashing
- Rate limiting
- Session rotation
- Secure cookies
- Account enumeration protection
- Brute-force protection
- Authorization checks

---

# 17. Guest Checkout

## Priority: P0

Customers should not necessarily need an account before purchasing.

Support:

```text
Guest
 ↓
Checkout
 ↓
Payment
 ↓
Order
 ↓
Licence delivery
 ↓
Optional account creation
```

Guest orders must still have a secure way to retrieve purchases.

---

# 18. Cart

## Priority: P0

Features:

- Add item
- Remove item
- Quantity rules
- Stock validation
- Price revalidation
- Product status validation
- Coupon
- Tax
- Cart persistence
- Guest cart
- Logged-in cart
- Guest → account cart merge

The server recalculates everything at checkout.

---

# 19. Wishlist

## Priority: P2

Support:

- Add/remove product
- Account persistence
- Availability indicator
- Price changes
- Optional wishlist emails

---

# 20. Checkout

## Priority: P0

Checkout must collect:

- Customer identity
- Email
- Billing details
- Country
- VAT details where applicable
- Order summary
- Discounts
- Tax
- Final total
- Terms acceptance
- **Withdrawal-right waiver consent** (see §50a) — a separate, unticked checkbox, recorded with timestamp and wording version
- **Region compatibility confirmation** when the product is region-locked and the customer's country differs
- Payment method

Checkout must also:

- Support **Strong Customer Authentication (3-D Secure)** — required for most EU card payments under PSD2, and the main liability shift against fraud chargebacks.
- Reserve stock when the payment session is created (with expiry), not after payment, so a customer is never charged for a key that doesn't exist. If reservation fails, block payment.
- Be safe against double-submit and refresh (one payment session per order).

Server must calculate:

```text
subtotal
- discount
+ tax
= final total
```

The browser cannot determine the final payable amount.

---

# 21. Payment System

## Priority: P0

Select payment provider based on:

- Client business location
- Customer geography
- Supported currencies
- Digital-goods rules
- Settlement
- Refund support
- Fraud tooling

**Gating risk:** several payment providers treat software-licence-key resale as restricted or high-risk and may refuse, freeze or reserve funds. Obtain **written acceptance of the business model** (including second-hand licences) from the chosen provider in Step 0, before integration work. Have a second provider identified as a fallback. The code already has a provider-neutral `PaymentProvider` boundary — keep it that way.

### Requirements

- Hosted payment page / provider-hosted fields (keeps the business out of card-data PCI scope)
- Secure payment flow
- Payment intent/reference
- Webhook
- Signature verification
- Idempotency
- Duplicate-event handling
- Payment state reconciliation
- Failed payments
- Cancelled payments
- Expired payments
- Refunds

Never store raw card information.

---

# 22. Order Management

## Priority: P0

Order model must preserve historical truth.

Order stores:

- Order number
- Customer
- Product snapshot
- SKU snapshot
- Price snapshot
- Currency
- Tax snapshot
- Discount snapshot
- Payment reference
- Payment status
- Fulfilment status
- Licence reference
- Timestamps

- Withdrawal-waiver consent record
- Customer location evidence (for VAT)
- Risk decision (for fraud review)

### States

The schema already separates three state machines — keep them separate rather than collapsing into one:

```text
OrderStatus:      pending → payment_pending → paid → processing → fulfilled → completed
                  side exits: cancelled, failed, refunded, partially_refunded
PaymentStatus:    unpaid → pending → authorized → paid → refunded / partially_refunded / failed
FulfilmentStatus: unfulfilled → processing → fulfilled / failed
```

Proposed additions (justify with a migration when the feature is built):

- `on_hold` (order) — paid but held for fraud/manual review before keys are released (§49).
- `awaiting_stock` (fulfilment) — paid but no key could be assigned; triggers alert and refund-or-restock decision.
- `disputed` flag or separate dispute record (§27) rather than an order status, since a dispute can open on a completed order.

Every transition is written to `OrderStatusEvent`.

---

# 23. Automatic Fulfilment

## Priority: P0

Core business flow:

```text
Order created + licence reserved (at checkout, with expiry)
      ↓
Verified payment (webhook, not browser redirect)
      ↓
Risk check → pass: continue / flag: on_hold for manual review
      ↓
Assign reserved licence
      ↓
Create fulfilment record
      ↓
Mark delivered
      ↓
Customer account
      ↓
Email
```

### Requirements

- Atomic assignment
- Transactional locking
- Race-condition protection
- Idempotency
- Retry handling
- Failed fulfilment recovery
- Manual admin recovery
- No duplicate delivery
- Audit trail

Critical test:

> Two customers buying the last available licence simultaneously must never receive the same key.

The database already enforces this (`LicenceAssignment.inventoryId @unique`); the test must prove it under concurrent load against PostgreSQL, not SQLite.

Also required:

- Scheduled job releasing expired reservations (`releaseExpired`) — without it, abandoned checkouts slowly drain sellable stock.
- Payment that arrives after its reservation expired: try to re-reserve; if no stock, `awaiting_stock` + alert, never a silent failure.

---

# 24. Licence Delivery

## Priority: P0

Customer should receive the licence through:

1. Order confirmation page
2. Customer account
3. Transactional email

Sensitive information should be displayed only to the authenticated purchaser and only when permitted.

Reveal controls already exist: every reveal and refused reveal is written to `LicenceAccessLog`, and reveals are rate-limited. Remaining decisions:

- **Email content:** send the key in the email, or a link to the secure reveal page? A link is safer (email is stored forever in many places) but adds friction; guest buyers need a signed, expiring link.
- Mark the moment of first reveal — this is the evidence that digital content was delivered (relevant to withdrawal rights and chargebacks).
- Revoked keys must disappear from the customer view and show an explanation.

---

# 25. Email System

## Priority: P0

Transactional emails:

- Verification
- Password reset
- Order confirmation
- Payment confirmation
- Licence delivery
- Refund
- Support response
- Low stock
- Admin security alerts

Requirements:

- Provider
- Templates
- Retry
- Delivery status
- Failure monitoring
- Sender authentication
- Domain configuration

---

# 26. Refunds

## Priority: P0 for full refunds (defective keys need them from day one); partial refunds P1

Refunds issue a **credit note**; the original invoice is never edited.

Admin workflow:

```text
Customer request
      ↓
Review
      ↓
Approve/reject
      ↓
Payment refund
      ↓
Licence handling
      ↓
Order update
      ↓
Customer notification
```

Must prevent:

- Double refund
- Unauthorized refund
- Incorrect licence re-entry
- Historical order corruption

---

# 27. Disputes / Chargebacks

## Priority: P1

Track:

- Payment dispute
- Chargeback
- Evidence
- Order
- Customer
- Payment reference
- Licence status
- Resolution
- Audit history

Digital licence products require careful handling because a delivered key may already have been exposed.

---

# 28. Discounts

## Priority: P1

Support:

- Percentage
- Fixed amount
- Product restrictions
- Category restrictions
- Publisher restrictions
- Minimum spend
- Maximum discount
- Start/end date
- Usage limit
- Customer limit
- Active/inactive
- Coupon analytics

Prevent coupon abuse.

---

# 29. Promotions

## Priority: P2

Support:

- Featured products
- Sale campaigns
- Homepage campaigns
- Category promotions
- Scheduled promotions
- Banner management
- Promotional landing pages

---

# 30. Support System

## Priority: P1

Customer support must link tickets to orders.

Features:

- Ticket creation
- Ticket number
- Customer
- Order
- Product
- Priority
- Status
- Assignment
- Replies
- Internal notes
- Attachments if required
- Email notifications
- Audit trail

---

# 31. Reviews

## Priority: P2

Support:

- Verified purchase
- Rating
- Review
- Moderation
- Report
- Approve/reject
- Spam controls
- Aggregate rating

---

# 32. Notifications

## Customer

- Payment status
- Order status
- Delivery
- Refund
- Support

## Admin

- Low stock
- Failed payment
- Failed fulfilment
- Failed email
- Suspicious activity
- Import failure
- System alerts

---

# 33. Admin Console

The admin console should become the client's operating system.

### Main navigation

```text
Dashboard

Catalogue
  Products
  Categories
  Publishers
  Product Imports

Inventory
  Licence Keys
  Stock Levels
  Imports
  Suppliers

Commerce
  Orders
  Customers
  Discounts
  Refunds
  Payments

Customer Experience
  Support
  Reviews

Analytics
  Sales
  Products
  Inventory
  Customers

Administration
  Admin Users
  Roles & Permissions
  Audit Logs
  Settings
```

---

# 34. Admin Dashboard

Metrics:

- Revenue
- Orders
- Customers
- Products
- Available keys
- Low-stock products
- Refunds
- Failed payments
- Failed fulfilments
- Average order value
- Top products
- Sales trends
- Recent orders
- Recent activity

Never show fake zeros when data does not exist.

Use:

> No data yet

when appropriate.

---

# 35. Admin Roles

Today the code has `admin` and `super_admin`, with permissions defined in code. Add finer roles when real staff join, not before:

```text
super_admin
admin
inventory_manager
support_agent
finance
```

Admin security (P0, because admins can reveal licence keys and issue refunds):

- **MFA mandatory for all admin accounts** (TOTP or passkeys).
- Re-authentication for the most sensitive actions (key reveal, bulk export, refund above threshold, role changes).
- Admin sign-in rate limiting and alerting on new-device sign-in.
- Viewing a raw key is its own permission, separate from managing inventory.

Permission matrix should cover:

- Products
- Catalogue imports
- Inventory
- Licence keys
- Orders
- Refunds
- Payments
- Customers
- Support
- Analytics
- Discounts
- Admin management
- Settings
- Audit logs

Least privilege is mandatory.

---

# 36. Settings

Admin-configurable settings should eventually include:

### Store

- Store name
- Logo
- Contact information
- Support email
- Default currency
- Timezone

### Commerce

- Tax settings
- Checkout settings
- Order settings
- Inventory thresholds

### Email

- Sender identity
- Templates
- Notifications

### Payment

- Provider configuration
- Test/live mode indicators

### Security

- Session policies
- Admin security
- Login controls

Sensitive credentials must remain in secure environment/secret management, not ordinary editable settings.

---

# 37. Analytics

## Sales

- Revenue
- Orders
- AOV
- Refund rate
- Payment failures

## Catalogue

- Top products
- Slow products
- Conversion
- Product views
- Search behaviour

## Inventory

- Available
- Sold
- Stock turnover
- Low stock
- Inventory value

## Customers

- New customers
- Returning customers
- Repeat purchases
- Customer lifetime value where meaningful

## Profitability

If legitimate cost data exists:

```text
Revenue
- Product cost
- Payment fees
- Refunds
= Gross contribution
```

Do not label revenue as profit without cost data.

---

# 38. Search

Search should support:

- Product name
- SKU
- Publisher
- Category
- Keywords

Admin search:

- Product
- SKU
- Order number
- Customer
- Licence fingerprint/reference

Sensitive key values must not be searchable in a way that exposes secrets.

---

# 39. SEO

Public site:

- Metadata
- Product metadata
- Category metadata
- Publisher metadata
- Canonical URLs
- Sitemap
- Robots
- Open Graph
- Structured data
- SEO-friendly slugs
- 404 pages
- Redirects

Preserve established URLs during migration.

---

# 40. Media Management

Support:

- Product images
- Publisher logos
- Category images
- Promotional banners

Requirements:

- Object storage/CDN where appropriate
- Image optimization
- File validation
- Size limits
- Safe filenames
- Alt text
- Orphan cleanup
- Access control

---

# 41. Security

Existing security must be preserved.

Already present:

- Database sessions
- Permission guards
- Permission re-checks
- CSRF
- Encrypted keys
- Key fingerprinting
- Audit log

Additional production hardening:

- Rate limiting
- Brute-force protection
- Security headers
- CSP where practical
- File upload security
- Import parser security
- Input validation
- Output encoding
- IDOR testing
- Privilege escalation testing
- Webhook verification
- Secret management
- Dependency audits
- Error sanitization
- Secure cookies
- Backup security

---

# 42. Audit System

Audit:

- Product changes
- Price changes
- Inventory imports
- Key state changes
- Orders
- Refunds
- Discounts
- Admin changes
- Role changes
- Settings
- Sensitive key actions

Audit records should include:

- Actor
- Action
- Resource
- Timestamp
- Result
- Relevant non-sensitive metadata

Never store raw keys or passwords in audit logs.

---

# 43. Database

Requirements:

- PostgreSQL
- Prisma migrations
- Foreign keys
- Unique constraints
- Appropriate indexes
- Transactions
- Concurrency protection
- Idempotency
- Connection pooling
- Backups
- Restore testing
- Migration strategy
- Staging database

Never reset production databases.

---

# 44. Reliability

Critical operations must be designed for failure.

Handle:

- Payment succeeds but browser closes
- Payment webhook arrives twice
- Payment webhook arrives late
- Key assignment fails
- Email fails
- Database transaction fails
- Supplier import partially fails
- Customer refreshes checkout
- Customer retries payment
- Admin double-clicks an action
- Two customers purchase the same last key

Every critical operation must be retry-safe where possible.

---

# 45. Observability

Implement:

- Error monitoring
- Structured server logs
- Payment monitoring
- Webhook monitoring
- Fulfilment monitoring
- Email monitoring
- Database monitoring
- Slow query monitoring
- Import monitoring
- Admin security alerts

Never log:

- Raw licence keys
- Passwords
- Payment secrets
- Session secrets

---

# 46. Performance

The demo has only a small catalogue. Production must not depend on demo scale.

Test with realistic data:

- 10,000+ products
- 100,000+ licence keys
- 100,000+ orders

Requirements:

- Database pagination
- Efficient filtering
- Indexed queries
- No N+1 queries
- Image optimization
- Server-side search
- Efficient imports
- Background processing for heavy tasks
- Caching where justified

---

# 47. Background Jobs

Introduce a reliable job mechanism when needed for:

- Email
- Large imports
- Inventory processing
- Analytics aggregation
- Supplier synchronisation
- Notifications
- Reconciliation
- Retryable fulfilment tasks

Jobs must be idempotent and observable.

---

# 48. Supplier Integrations

Future integrations may include:

- Supplier API
- Supplier CSV feed
- Supplier stock feed
- Supplier pricing feed
- Automatic inventory sync
- Automatic product sync

Every external integration needs:

- Authentication
- Error handling
- Rate limiting
- Retry
- Logging
- Import history
- Reconciliation
- Manual override

---

# 49. Fraud & Abuse Prevention

## Priority: baseline is P0, advanced scoring is P3

Licence keys are instantly delivered and instantly resold, which makes this store a prime target for stolen-card fraud. A single wave of fraudulent orders can cost both the stock and the payment account. A minimal baseline must ship with payments:

- 3-D Secure on card payments.
- Provider's built-in fraud screening enabled.
- Per-customer / per-card / per-IP velocity limits and a maximum quantity per order.
- Rules that put an order `on_hold` before key release (e.g. first order above a threshold, country mismatch between card and IP, high-value products).
- Manual review queue in admin with approve / reject-and-refund.

Because digital keys are high-risk inventory, implement protections against:

- Payment fraud
- Multiple failed payments
- Coupon abuse
- Account abuse
- Automated checkout
- Licence scraping
- Excessive key reveals
- Suspicious refund patterns
- Chargeback abuse

Possible controls:

- Rate limits
- Risk scoring
- Manual review
- Order limits
- Velocity checks
- Device/IP signals where legally appropriate

Do not collect unnecessary personal data.

---

# 50. Compliance & Legal

The client must obtain professional/legal confirmation for:

- Business registration
- Software licence resale rights
- Supplier agreements
- Trademark usage
- VAT/tax
- Digital goods regulations
- Refund policy
- Privacy policy
- Terms of service
- Consumer rights
- Invoice requirements
- Data retention
- Payment provider requirements

LicenseHub must only sell licences the business is legitimately authorized to resell.

For `second_hand` licences specifically: EU case law allows resale of used software licences only under conditions (e.g. the original licence was perpetual, sold in the EU, and the seller's copy is made unusable). The business must be able to prove those conditions per batch — capture that evidence at import.

---

# 50a. EU Consumer Law for Digital Content

## Priority: P0

EU consumers normally have a **14-day right of withdrawal**. For digital content not on a physical medium, that right is lost only if, **before delivery**, the customer:

1. expressly consents to immediate delivery, and
2. acknowledges they lose the withdrawal right,

and the business confirms this on a **durable medium** (e.g. the confirmation email).

Without this, a customer can use a key and still demand a refund within 14 days. Requirements:

- Separate unticked checkbox at checkout with the exact legal wording (from the lawyer).
- Store consent text version + timestamp on the order (the `Consent` concept already exists).
- Include the confirmation in the order email.
- Refund policy page consistent with this.

---

# 50b. Data Protection (GDPR)

## Priority: P0 for basics, P1 for self-service

- Privacy policy and records of processing.
- Data processing agreements with payment, email, hosting and monitoring providers.
- Cookie consent that actually blocks non-essential scripts until accepted.
- Retention schedule: tax law requires keeping order and invoice data for years (country-dependent, often 7–10). **Account deletion must therefore anonymise the customer, not delete their orders.**
- Data export and deletion requests handled within one month.
- Minimal collection: no address beyond billing country unless invoicing requires it.

---

# 50c. Accessibility

## Priority: P1 (confirm applicability)

The **European Accessibility Act** applies to B2C e-commerce in the EU from June 2025 (microenterprises are exempt). Target WCAG 2.1 AA for storefront, checkout and account pages; checkout is the most important to get right. Confirm with legal whether the business is exempt.

---

# 51. Demo → Production Migration

Before removing demo data:

1. Backup database.
2. Identify all demo records.
3. Identify references.
4. Import legitimate publishers.
5. Import legitimate categories.
6. Import legitimate products.
7. Import legitimate licence inventory.
8. Verify every product.
9. Verify every key batch.
10. Verify prices.
11. Verify activation instructions.
12. Verify images.
13. Verify supplier provenance.
14. Test storefront.
15. Test checkout.
16. Test fulfilment.
17. Remove demo records through controlled migration.
18. Remove demo-only UI.
19. Remove demo environment assumptions.
20. Perform production acceptance testing.

Do not simply delete demo records if they are referenced by history.

---

# 52. Production Environments

Maintain:

```text
LOCAL
STAGING
PRODUCTION
```

Never develop directly against production.

Each environment should have:

- Separate database
- Separate secrets
- Separate payment mode
- Separate email configuration
- Appropriate access control

---

# 53. Deployment

Requirements:

- Production hosting
- HTTPS
- Custom domain
- DNS
- Production PostgreSQL
- Secret management
- CI/CD
- Database migration process
- Rollback strategy
- Monitoring
- Error tracking
- Backup

---

# 54. Backups & Disaster Recovery

Must define:

- Backup frequency
- Backup retention
- Encryption
- Off-site backup
- Restore process
- Recovery Point Objective
- Recovery Time Objective
- Restore testing

A backup that has never been restored should not be considered verified.

---

# 55. Testing

## Unit

Test:

- Pricing
- Tax
- Discounts
- Product validation
- Key validation
- Inventory states
- Order states
- Refunds
- Permissions

## Integration

Test:

- Authentication
- Admin authorization
- Product CRUD
- Product publishing
- Product imports
- Key imports
- Cart
- Checkout
- Payment
- Webhooks
- Orders
- Fulfilment
- Email
- Refunds

## Security

Test:

- Unauthorized access
- IDOR
- CSRF
- Privilege escalation
- Rate limits
- Key exposure
- Webhook spoofing
- File uploads
- Import attacks

## E2E

Complete real workflow:

```text
Browse
 ↓
Search
 ↓
Product
 ↓
Cart
 ↓
Checkout
 ↓
Payment
 ↓
Webhook
 ↓
Order
 ↓
Licence assignment
 ↓
Email
 ↓
Customer account
 ↓
Admin order
 ↓
Inventory decrease
```

---

# 56. Client Acceptance Testing

The client must personally be able to:

### Catalogue

- [ ] Add product
- [ ] Edit product
- [ ] Publish product
- [ ] Archive product
- [ ] Import 100+ products

### Inventory

- [ ] Import 100+ keys
- [ ] View stock
- [ ] Identify low stock
- [ ] Disable/revoke inventory

### Commerce

- [ ] View order
- [ ] View customer
- [ ] Process refund
- [ ] Create discount

### Support

- [ ] Open ticket
- [ ] Reply
- [ ] Resolve ticket

### Analytics

- [ ] View sales
- [ ] View inventory
- [ ] View top products

### Administration

- [ ] Create admin
- [ ] Assign role
- [ ] Review audit logs

If the client cannot perform these operations without developer assistance, the product is not operationally complete.

---

# 57. Product Documentation

Create documentation for:

- Admin guide
- Product creation
- Bulk product import
- Licence import
- Supplier workflow
- Orders
- Refunds
- Discounts
- Support
- Customer management
- Roles
- Security
- Backups
- Deployment
- Incident recovery

---

# 58. Product Roadmap After Launch

Once core commerce is stable:

## Phase 2 growth

- Supplier APIs
- Advanced analytics
- Automated stock synchronisation
- Dynamic pricing
- More currencies
- Multi-language
- Affiliate system
- Referral system
- Gift cards
- Advanced promotions
- Abandoned-cart recovery
- Customer segmentation
- Loyalty system

## B2B

- Business accounts
- Bulk purchasing
- Corporate pricing
- Credit limits
- Purchase orders
- Invoices
- Team accounts
- Approval workflows

## Marketplace expansion

- Multiple suppliers
- Supplier portal
- Supplier settlement
- Supplier inventory feeds
- Marketplace commission model

---

# 59. Implementation Priority

## P0-B — Business gating (not code, but blocks launch)

1. Written reseller authorisation per publisher / product line
2. Payment provider written acceptance of the business model
3. VAT model confirmed with accountant
4. Terms, privacy, refund policy and withdrawal-waiver wording from a lawyer

## P0 — Must work before real customers

5. Database as catalogue source of truth
6. Real product management (incl. delivery types)
7. Bulk product import
8. Licence inventory + bulk licence import with provenance
9. Encryption key management (secret store, escrow, rotation, restore test)
10. Pricing (server-side, VAT-inclusive display, Omnibus price history)
11. Tax/VAT + invoices
12. Customer accounts + auth rate limiting
13. Cart + checkout (withdrawal consent, region confirmation, reservation at checkout)
14. Payment integration + verified webhooks + 3-D Secure
15. Orders + atomic fulfilment + reservation-expiry job
16. Licence delivery + transactional email
17. Baseline fraud controls + manual review queue
18. Refunds (full; partial can be P1) — needed for defective keys from day one
19. Defective-key replacement workflow
20. Admin MFA
21. Staging environment
22. Backups with tested restore
23. Monitoring and alerting for payments, webhooks, fulfilment
24. Critical testing (concurrency, webhook replay, E2E in provider test mode)

## P1 — Required for professional operation

25. Chargebacks / disputes workflow
26. Support ticketing
27. Discounts
28. Supplier management (purchases, claims, performance)
29. Finer admin roles
30. Analytics
31. GDPR self-service (export, deletion/anonymisation)
32. Accessibility (WCAG 2.1 AA)
33. Client documentation
34. Disaster recovery plan (RPO/RTO)

## P2 — Growth

35. Reviews
36. Promotions
37. Wishlist improvements
38. Advanced analytics
39. Supplier APIs
40. Automated inventory sync
41. Multi-currency
42. Multi-language
43. Abandoned cart
44. Affiliate/referral system

## P3 — Advanced platform

45. B2B
46. Supplier portal
47. Marketplace model
48. Dynamic pricing
49. Advanced fraud scoring
50. Enterprise accounts
51. Advanced automation

Rationale for moves: refunds and replacements are needed the first time a key fails; staging is where payments are tested so it can't come after them; monitoring of payments/fulfilment is how failures in §44 are noticed at all.

---

# 60. Definition of a Full Product

LicenseHub is **not complete** merely because:

- The storefront looks good.
- The admin dashboard exists.
- Products can be created.
- Keys can be imported.
- Tests pass.

LicenseHub becomes a full product when this works reliably:

```text
SUPPLIER
   ↓
Legitimate product + inventory
   ↓
ADMIN IMPORT
   ↓
PRODUCT PUBLISHED
   ↓
CUSTOMER DISCOVERS PRODUCT
   ↓
SEARCH / FILTER / PRODUCT PAGE
   ↓
CART
   ↓
CHECKOUT
   ↓
SERVER-CALCULATED TOTAL
   ↓
PAYMENT
   ↓
VERIFIED WEBHOOK
   ↓
ORDER CREATED
   ↓
ATOMIC LICENCE ASSIGNMENT
   ↓
FULFILMENT
   ↓
EMAIL
   ↓
CUSTOMER ACCOUNT
   ↓
LICENCE ACCESS
   ↓
ADMIN ORDER RECORD
   ↓
INVENTORY UPDATED
   ↓
ANALYTICS
   ↓
AUDIT LOG
```

And if something goes wrong:

```text
Payment failure
→ retry/recovery

Webhook duplicate
→ idempotent handling

No stock
→ no sale / safe failure

Fulfilment failure
→ retry + admin recovery

Email failure
→ retry without duplicate delivery

Refund
→ payment + order + licence state handled safely

Chargeback
→ order flagged + evidence workflow

Database failure
→ transaction rollback

Server failure
→ recover from durable state
```

---

# 61. Non-Negotiable Product Principles

1. PostgreSQL is the commercial source of truth.
2. The client must not need developer access for routine operations.
3. Bulk operations are mandatory for products and licences.
4. Licence keys are sensitive secrets.
5. Never expose raw keys unnecessarily.
6. Never sell the same key twice.
7. Never trust browser prices.
8. Never trust browser payment status.
9. Payment webhooks must be verified.
10. Critical operations must be transactional.
11. Critical operations must be idempotent.
12. Historical orders must remain historically accurate.
13. Do not hard-delete records needed for history.
14. Every sensitive admin operation must be authorized server-side.
15. Every sensitive operation must be auditable.
16. Never fake business metrics.
17. Never silently partially import inventory.
18. Never reset production data.
19. Never sell licences without legitimate sourcing.
20. Production readiness requires end-to-end testing.
21. Client acceptance testing is mandatory.
22. A visually complete site is not a commercially complete product.

---

# 62. Current Next Milestone

## STEP 0 — BUSINESS GATING (runs in parallel with Step 2, owned by the client)

- Reseller authorisation per publisher, including evidence for second-hand licences.
- Payment provider chosen and business model accepted in writing; fallback provider identified.
- VAT model confirmed (OSS, B2B reverse charge, invoice format).
- Legal texts drafted: terms, privacy, refund policy, withdrawal-waiver wording.
- Company details for `lib/site.ts`.

**Exit:** all four P0-B items signed off. If the payment provider refuses, Step 5 design changes — find out now.

## STEP 2 — DATABASE-BACKED STOREFRONT (DONE, verified 2026-10-30)

- Audit catalogue files and PostgreSQL product data; map both systems.
- Make PostgreSQL authoritative; move storefront reads to the database.
- Preserve current storefront behaviour and URLs (use `ProductSlugAlias` for any changes).
- Only `commercial` + `active` variants are sellable; `reference` records stay informational.
- Add/adjust tests; verify admin → storefront changes.

**Exit:** catalogue files no longer read at runtime; editing a product in admin changes the storefront with no deploy; 270 existing tests still pass; no public query selects licence ciphertext.

## STEP 3 — CATALOGUE + INVENTORY TOOLING (with test keys only)

- Bulk product import, delivery types, product states.
- Bulk licence import with provenance, low-stock alerts.
- Encryption key management (§10b) set up for staging.
- Staging environment with its own database and secrets.

**Done so far (2026-10-30):** admin licence-key detail page and *disable* (`available` → `invalid`, audited with reason; reserved/assigned/delivered refused until the Step 6 replacement/refund flow exists). Stock-levels page and key search. **Licence import batch provenance (§11) done and verified:** per-batch importer, time, file, purchase reference and cost per key; batch pages; a 1,000-key import verified through the real UI and API. **Admin bulk product import (§7) done and verified (2026-10-31):** CSV and XLSX upload, column mapping, validation, duplicate detection, preview, acknowledged skip, one-transaction import, import history, rollback, audit; 100+ products verified in tests and in a browser against a production build. Not done: delivery types, configurable low-stock threshold, XLSX key import, a downloadable error report, staging environment, key-management setup, and the 100+ products / 1,000+ test keys run **on staging** (local verification is not staging acceptance).

**Exit:** client imports 100+ products and 1,000+ **test** keys on staging without developer help. No real keys anywhere yet.

## STEP 4 — CUSTOMER + CART + CHECKOUT

- Auth rate limiting (done for login, register, forgot/reset password, admin login; still to do: verify-email, resend-verification, customer password change, per-account lockout), admin MFA.
- Checkout with server pricing, VAT display, withdrawal consent, region confirmation, reservation at checkout.

**Exit:** a customer can reach the payment step on staging with correct gross price and recorded consents; reservation expiry job running.

## STEP 5 — PAYMENTS + ORDERS + FULFILMENT + EMAIL

- Provider integration in test mode, verified webhooks, 3-D Secure.
- Atomic fulfilment, `on_hold` review queue, baseline fraud rules.
- Transactional email (delivery depends on it, so it moves here from Step 6).
- Invoices.

**Exit:** full E2E in provider test mode including declined card, duplicate webhook, out-of-order webhook, stock exhausted after payment, and the concurrent last-key test on PostgreSQL.

## STEP 6 — REFUNDS + REPLACEMENTS + SUPPORT

- Refund workflow with licence revocation and credit notes.
- Defective-key replacement and supplier claims.
- Support tickets linked to orders.

**Exit:** client processes a refund and a key replacement on staging unaided; orders, payments and provider dashboard reconcile to the cent.

## STEP 7 — OPERATIONS + SECURITY HARDENING

- Monitoring and alerting, backups with a restore test (including encryption-key escrow restore).
- CSP with nonce, dependency audit, IDOR / privilege-escalation testing, audit-table DB permissions.
- Analytics and admin dashboard with real data only.
- GDPR export/anonymisation.

**Exit:** a restore drill from backup to a fresh environment decrypts keys correctly; security review findings closed.

## STEP 8 — REAL CATALOGUE MIGRATION + PRODUCTION LAUNCH

- First real licence keys imported **now**, into production only.
- Live-mode purchase and refund with a small real order before announcing.
- Client acceptance testing (§56), then the launch gate (§63).

---

# 63. Final Launch Gate

Do not declare LicenseHub production-ready until all P0 requirements are complete and verified.

The final launch review must verify:

- [ ] Real database
- [ ] Real products
- [ ] Legitimate licence supply
- [ ] Database-backed storefront
- [ ] Real customer accounts
- [ ] Real cart
- [ ] Real checkout
- [ ] Real payment processing
- [ ] Verified webhooks
- [ ] Real orders
- [ ] Atomic fulfilment
- [ ] Real licence delivery
- [ ] Transactional email
- [ ] Refund workflow
- [ ] Admin permissions
- [ ] Audit logs
- [ ] Security testing
- [ ] Backups
- [ ] Restore test
- [ ] Monitoring
- [ ] Error tracking
- [ ] E2E tests
- [ ] Client acceptance testing
- [ ] Legal/business requirements confirmed
- [ ] Payment provider written acceptance of the business model
- [ ] VAT/OSS registration and invoicing verified
- [ ] Withdrawal-waiver consent captured and confirmed by email
- [ ] 3-D Secure and baseline fraud rules active; manual review queue staffed
- [ ] Admin MFA enforced for every admin account
- [ ] Encryption key in secret store, escrowed separately, restore-tested
- [ ] Defective-key replacement workflow tested
- [ ] Reservation-expiry job running and monitored
- [ ] Live-mode small purchase + refund completed and reconciled
- [ ] Production deployment verified

**Only after this gate should demo data and demo-only assumptions be removed permanently.**
