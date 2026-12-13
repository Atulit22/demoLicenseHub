# Developer guide (Hinglish): licence management, fraud/leak protection, payment flow

Ye guide un developers ke liye hai jo LicenseHub par pehli baar kaam kar rahe hain. Teen sawaalon ka jawab deti hai:

1. Admin licence keys ko kaise manage karta hai?
2. Fraud aur secret/data leak kaise roka jata hai?
3. Payment aur product purchase kaise handle hota hai?

Har section mein pehle **concept**, phir **code kahan hai**, phir **step by step kya karna hai**.

> **Sabse pehle ye samjho:** in teeno cheezon ka code already bana hua aur tested hai. Naya system likhna nahi hai. Kaam ye hai:
> (a) samajhna ki kya bana hai, (b) local par chala ke dekhna, (c) jo cheezein baaki hain unhe configure/apply karna.
> Jahan ye guide aur code alag bole, **code sahi hai**. Launch blockers ki chhoti list: [LAUNCH-ROADMAP.md](LAUNCH-ROADMAP.md).

## Abhi ki halat (2026-11-16)

| Cheez | Status |
|---|---|
| Licence import, encryption, reserve/assign, reveal, disable, batch withdraw, defective-key report | Bana hai, tests pass |
| Order + payment state machine, Stripe adapter, webhooks, refunds | Bana hai, sirf fake provider aur stubs ke against tested |
| Real Stripe account, real SMTP, hosted deployment | **Kabhi nahi chala** |
| `COMMERCE_ENABLED` | **Off**. Storefront par kuch bhi kharida nahi ja sakta |
| Catalogue | 54 reference products, bina price, bina stock |

Status ke shabd jo neeche use honge: **BANA HAI** (code + tests maujood), **CONFIG** (sirf env variable ya admin panel mein value daalni hai),
**APPLY** (script/step chalana hai), **DECISION** (owner ko tay karna hai, developer guess na kare), **NAHI BANA** (code likhna padega).

## Step 0: local setup (teeno sections ke liye zaroori)

```sh
npm install
npm run db:dev        # alag terminal mein chalta rehne do: embedded PostgreSQL + migrations + reference catalogue seed
npm run db:fixtures   # synthetic customer, admin, ek bikne wala product (fixture-office-suite) aur 10 nakli licence keys
npm run dev           # db:fixtures ke baad restart karo
```

`db:fixtures` `.env.local` mein sirf wahi settings jodta hai jo missing hain (fake payment provider, test tax rule). Details: [README.md](../README.md).

Poora purchase journey apne aap chalane ke liye: `npm run e2e:checkout` ([e2e/README.md](../e2e/README.md)).
Tests: `npm run test:all` (unit + PostgreSQL integration).

**Rule:** asli licence key ya asli Stripe key kabhi local fixture, chat, issue ya commit mein mat daalo.

---

# Part 1: Licence management

## 1.1 Concept

Model **"pehle bulk mein kharido, phir stock se baanto"** hai. Recharge-card ki dukaan jaisa:

```
Supplier se keys kharido (app ke bahar)
        │
        ▼
Admin file upload karta hai  ──▶  har key encrypt hoke DB mein "available"
        │
Customer order banata hai    ──▶  key "reserved" (15 min hold)
        │
Payment confirm (webhook)    ──▶  order "paid", staff review ka intezaar. KOI key assign nahi hoti, koi licence email nahi jaati
        │
Staff order dekhta hai, har line ki key KHUD chunta hai, approve karta hai
                             ──▶  key "assigned" (order line se bandh gayi, staff ki id aur time record) + "licence ready" email queue
        │
Customer "reveal" dabata hai ──▶  key "delivered" (ab customer ne dekh li)
```

**Email ke teen alag stage:** (1) *Payment received*: payment par apne aap, receipt jaisi; (2) *Welcome email*: **staff** order dekhne ke baad `/admin/orders/[id]` par "Send welcome email" dabata hai (confirm + reason, audit mein naam); (3) *Licence ready*: key chunke approve karne par. Teeno ka status, attempts aur time alag dikhta hai. Welcome email zaroori gate nahi hai aur kabhi key assign ya deliver nahi karti. Do baar dabane par bhi ek hi jaati hai. Fail ho jaye to automatic retry hota hai; 8 koshish ke baad "Failed" dikhta hai aur **Send again** se audited retry hota hai.

**Niyam (badla nahi ja sakta):** licence ka fulfilment hamesha manual hai. Payment, Stripe/PayPal webhook, capture, reconciliation ya koi scheduled job kabhi key assign ya deliver nahi karta. `FULFILMENT_MODE` ab exist nahi karta: koi bhi value config ko band kar deti hai aur `deploy:check-env` fail karta hai. Approval bina key chune fail hota hai (`422 invalid_choice`). Checkout par jo key hold hui thi wo sirf stock hold hai; wo tabhi assign hoti hai jab staff use chune.

App **kabhi key generate nahi karta**. Stock kam pade to error aata hai, nakli key nahi banti.

Dusra model (order aane par supplier ki API se turant key kharidna) **NAHI BANA**. `Supplier` tables hain, par koi supplier API integration nahi hai.

## 1.2 Key ke 6 status

`LicenceInventoryStatus` ([prisma/schema.prisma](../prisma/schema.prisma#L127-L134)):

| Status | Matlab | Wapas bik sakti hai? |
|---|---|---|
| `available` | Stock mein padi hai | Haan |
| `reserved` | Kisi order ke liye hold (`reservedUntil` tak) | Hold khatam hone par `available` |
| `assigned` | Payment aa gaya, order line ko mil gayi, customer ne abhi dekhi nahi | Nahi |
| `delivered` | Customer ne reveal kar li | Nahi |
| `revoked` | Refund/replacement ke baad wapas le li | Nahi |
| `invalid` | Admin ne disable ki (kharab/leaked/recall) | Kabhi nahi |

## 1.3 Code kahan hai

| Kaam | File |
|---|---|
| Pure rules (reserve, assign, revoke; DB nahi chhoota) | [src/server/commerce/licence.ts](../src/server/commerce/licence.ts) |
| DB operations (stock, fulfil, release, revoke) | [src/server/repositories/licences.ts](../src/server/repositories/licences.ts) |
| Reservation aur hold (15 min, payment par extend) | [src/server/repositories/reservations.ts](../src/server/repositories/reservations.ts) |
| File parse (CSV/TXT/XLSX), key shape check, masking | [src/server/admin/licenceImport.ts](../src/server/admin/licenceImport.ts) |
| Import plan/commit, disable, expiry, batch withdraw | [src/server/repositories/adminLicences.ts](../src/server/repositories/adminLicences.ts) |
| Encrypt / decrypt / fingerprint | [src/server/commerce/security.ts](../src/server/commerce/security.ts#L72-L90) |
| Customer reveal | [src/server/repositories/customerLicences.ts](../src/server/repositories/customerLicences.ts#L71) |
| Defective-key reports | [src/server/repositories/licenceReports.ts](../src/server/repositories/licenceReports.ts) |
| Tables | `LicenceBatch`, `LicenceInventory`, `LicenceAssignment`, `LicenceReport`, `LicenceAccessLog` ([schema](../prisma/schema.prisma#L1011)) |
| Admin pages | `src/app/admin/(console)/licences/*`, `src/app/admin/(console)/inventory/page.tsx` |

Do database guarantees jo code ke bug se bhi bachate hain:

- `LicenceInventory.keyFingerprint` **UNIQUE** hai: same key do baar stock nahi ho sakti.
- `LicenceAssignment.inventoryId` **UNIQUE** hai: ek key do customers ko nahi ja sakti.

## 1.4 Step by step: ek naya product bechne layak banana (one-time, per product)

Ye sab admin console (`/admin`) mein hota hai. Pricing aur supplier ke kaam ke liye `super_admin` role chahiye ([permissions.ts](../src/server/auth/permissions.ts)).

1. **Admin banao:** `npm run admin:create -- --email <email> --name <naam> --role super_admin`. Production mein pehle two-step (MFA) enrol karna padega.
2. **Supplier banao** (`/admin/suppliers/new`). Apna khud ka stock hai to product page par **"Own stock"** action use karo; wo internal supplier `licensehub-own-stock` bana ke product ko map kar deta hai.
3. **Product ko commercial banao.** Reference product ho to product page par **Promote** (slug type karke confirm). Naya ho to `/admin/products/new` ya bulk import `/admin/products/import`.
4. **Price aur tax class do** (`/admin/pricing`). Selling price LicenseHub ka apna hona chahiye; publisher ka list price selling price ke slot mein DB check se refuse hota hai.
5. **Supplier mapping** (`/admin/supplier-mappings/new`): supplier ka SKU is product se jodo, agreement confirmed ho.
6. **Availability set karo** (`/admin/availability`) aur product ko **active** karo.
7. **Keys import karo** (neeche 1.5).

Product tabhi order ho sakta hai jab `orderability()` ke saare rules pass hon: commerce on, status `active`, origin `commercial`, resale authorised, selling price maujood, availability `in_stock`/`low_stock`, stock zero nahi. Rules: [COMMERCE-ARCHITECTURE.md](COMMERCE-ARCHITECTURE.md), code [variant.ts](../src/server/commerce/variant.ts).

## 1.5 Step by step: keys import karna (har bulk purchase par)

1. Supplier se keys aur invoice lo. File banao:

   ```csv
   product,license_key,region
   fixture-office-suite,XXXXX-XXXXX-XXXXX-XXXXX-XXXXX,global
   ```

   `product` = SKU, slug ya unique naam. TXT format mein har line par ek key, product form mein chuno. Limit: 5,000 rows, XLSX 2 MB.
2. `/admin/licences/import` kholo (permission `licences:manage`).
3. **Purchase reference** (supplier invoice number) aur **cost per key + currency** bharo. Dono saath dene hain ya dono khaali. Ye baad mein defective-key claim, chargeback evidence aur margin ke kaam aata hai.
4. **Preview** dabao. Har row classify hoti hai: ready / file mein duplicate / pehle se stocked / invalid (line number aur reason ke saath). Preview kuch store nahi karta aur key ke sirf aakhri 4 characters dikhata hai.
5. **Commit** dabao. Agar koi row skip hogi to commit refuse hota hai jab tak aap confirm na karo (`acceptSkipped`).
6. Commit ek hi transaction mein: keys encrypt + fingerprint hoke insert, ek `LicenceBatch`, ek audit row (`licence.import`).
7. `/admin/inventory` par ginti check karo (available / reserved / sold / disabled).

Import refuse hone ke aam kaaran: `ENCRYPTION_KEY` set nahi (503), product reference-only hai, region mismatch, product ka koi authorised supplier mapping nahi, expiry past mein hai.

API: `POST /api/admin/licences/import` (`mode`: `preview`/`commit`; `format`: `csv`/`txt`/`xlsx`). Poore rules: [ADMIN.md](ADMIN.md).

## 1.6 Roz ka kaam (operations)

| Situation | Kya karna hai | Kahan |
|---|---|---|
| Stock kam ho raha hai | `alertOperators` job `OPS_ALERT_EMAIL` ko mail karta hai; nayi keys kharido aur import karo | `/admin/inventory`, `/admin/exceptions` |
| Payment aa gaya par key nahi mili | Restock karo, phir order ko dobara approve karo aur key phir se **khud chuno** (idempotent; key lock hoti hai, do baar assign nahi hoti) | `/admin/orders/[id]` (`POST /api/fulfilment`) |
| Ek key kharab/leaked | **Disable** (confirm + reason). Key `invalid`, kabhi nahi bikegi | `/admin/licences/[id]` |
| Poora batch kharab (supplier recall) | **Withdraw unsold keys**. Sirf `available` keys invalid hoti hain; reserved aur sold ko nahi chhedta | `/admin/licences/batches/[id]` |
| Customer bole "key kaam nahi kar rahi" | Report par decide karo: **Replace** / **Withdraw (invalidate)** / **Decline** | `/admin/support/[id]`, [LICENCE-REPORTS.md](LICENCE-REPORTS.md) |
| Supplier ne expiry date batayi | "Record expiry" (reference zaroori). Expired key bikti nahi | `/admin/licences/[id]` |

## 1.7 Developer ke liye baaki kaam

| # | Kaam | Type |
|---|---|---|
| L1 | Asli suppliers, authorisations, prices, asli stock load karna (B7) | DECISION + data entry |
| L2 | Bundle product ki delivery kaise ho (D-07): abhi ek bundle unit = ek key | DECISION, phir schema + fulfilment change |
| L3 | Subscription expiry par reminder (D-10): `termMonths` hai, koi job nahi | DECISION, phir job + email template |
| L4 | Faulty key ka warranty window (D-11): abhi report ki koi time limit nahi | DECISION, phir rule `licenceReports.ts` mein |
| L5 | Supplier API se just-in-time key kharidna | NAHI BANA. Sirf tab banao jab owner maange |

Naya licence feature likhte waqt ye niyam mat todna:

- Key ka plaintext kabhi log, API list response, audit metadata, email ya error message mein nahi jaayega. Sirf reveal endpoint key lautata hai.
- Status badalne wala har kaam ek transaction mein aur order lock (`lockOrder`) ke andar.
- Key uthate waqt `FOR UPDATE SKIP LOCKED` use karo taaki do requests same key na le.
- Har admin action ka audit row (`src/server/admin/audit.ts`).

## 1.8 Verify kaise karein

```sh
npm run catalogue:test      # unit tests (licence.test.ts, licenceImport.test.ts shamil)
npm run test:integration    # adminLicences, licences, licenceReports, licenceExpiry, fulfilment integration files
```

Manual: fixtures ke saath `/admin/licences/import` par ek TXT file (strings jisme `TEST` likha ho) preview + commit karo, phir wahi file dobara commit karo: saari rows "already stocked" aani chahiye.

---

# Part 2: Fraud aur leak se bachav

## 2.1 Soch (threat model)

| Hamla | Bachav ka tareeka |
|---|---|
| Customer browser se price badal de | Server price khud nikalta hai; body mein price bhejna `400` |
| "Maine pay kar diya" jhooth | Sirf provider ka signed webhook order ko paid karta hai |
| Ek key do logon ko | DB `UNIQUE` constraints |
| Chori ke card se kharidna, phir chargeback | Verified email, spend caps, Stripe 3-D Secure, dispute handling |
| Coupon code guess karna | Rate limit + generic refusal message |
| Stock ko hold karke rokna | Reservation expiry + order rate limit (poora band nahi, dekho 2.4) |
| DB dump chori | Keys AES-256-GCM encrypted; `ENCRYPTION_KEY` DB mein nahi |
| Admin account hack | MFA, strict cookie, rate limits, audit log |
| Dusre customer ka order/key dekhna | Har query customer id se scoped; doosre ka order `404` |

## 2.2 Jo bana hua hai (BANA HAI)

**Request gates.** Har API route ek hi kram mein checks chalata hai ([http.ts](../src/server/commerce/http.ts)):
request shape → Origin check → authentication → authorization → strict validation → commerce switch → operation.
Unknown field ya price/total/tax/currency/status body mein ho to `400`.

**Paisa.**
- Amount hamesha order ke stored total se ([payment.ts](../src/server/commerce/payment.ts#L210) `beginPayment`, amount parameter hai hi nahi).
- Webhook: raw body par HMAC-SHA256 verify, 5 minute replay window, har event id ek baar, amount/currency mismatch reject, body 256 KB cap ([stripe.ts](../src/server/commerce/providers/stripe.ts), [body.ts](../src/server/security/body.ts)).
- Idempotency keys: double click = ek order, ek payment, ek refund.
- Cancel/fail ho chuke order par paisa aaye: automatic full refund, key assign nahi (`late_capture` exception).

**Account aur abuse.**
- Email verify kiye bina order ya payment nahi (`403 email_not_verified`).
- Rate limits ([rateLimit.ts](../src/server/rateLimit.ts#L30)): login 20/15 min per address, account 10/15 min per email, order creation 10/10 min per customer, reveal 30/10 min, coupon 60/10 min, data export 5/hour. `RATE_LIMITS` env se override.
- Password policy offline common-password check ke saath ([policy.ts](../src/server/auth/policy.ts)).
- First-order coupon: ek customer, ek live order ([CHECKOUT.md](CHECKOUT.md)).

**Licence keys.**
- At rest encrypted (`encryptSecret`), duplicate detection HMAC fingerprint se (`fingerprintSecret`).
- Sirf ek endpoint key lautata hai: `POST /api/orders/<id>/licences/<assignmentId>/reveal`. Owner-only, rate-limited, har reveal aur har refused attempt `LicenceAccessLog` mein.
- Emails mein key kabhi nahi; "licence ready" mail sirf account ka link deta hai.
- Admin bhi key ka plaintext nahi dekhta: list aur detail pages sirf metadata dikhate hain.

**Customer data.**
- Card data app mein aata hi nahi (Stripe hosted page). `Payment` table mein sirf provider id, amount, status.
- Passwords hashed, session/reset tokens ka sirf hash store hota hai.
- Consent ke saath customer ka IP HMAC ke roop mein, clear mein nahi.
- Data export (`GET /api/customer/export`) explicit `select` se keys, hashes, provider ids, staff notes bahar rakhta hai.

**Admin.**
- Roles `admin` / `super_admin`, permissions code mein ([permissions.ts](../src/server/auth/permissions.ts)); har admin page `guard(permission)` aur har admin route ek permission declare karta hai (test enforce karta hai: [architecture.test.ts](../src/server/architecture.test.ts)).
- TOTP MFA + 10 recovery codes; cookie `__Host-lh_admin`, `Secure`, `HttpOnly`, `SameSite=Strict`.
- `AdminAuditLog`, `FulfilmentEvent`, `Invoice` par DB triggers `UPDATE/DELETE` rokte hain.

**Nigrani.**
- `checkIntegrity` job har ghante invariants check karta hai (koi key do baar nahi biki, refunds ka hisaab sahi, har key encrypted). Violation = critical exception.
- Stripe ke bahar hua refund/dispute "provider case" banata hai aur us payment ke refunds hold ho jaate hain ([PAYMENTS-STRIPE.md](PAYMENTS-STRIPE.md)).

## 2.3 Step by step: jo abhi karna baaki hai

Is kram mein karo. Har step ke baad verify likha hai.

**S1. Secrets banao aur sahi jagah rakho (CONFIG)**

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"      # ENCRYPTION_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # JOBS_SECRET
```

- Sirf host ke environment variables mein daalo, "secret" mark karke. Git, `.env.example`, chat, issue mein kabhi nahi.
- `ENCRYPTION_KEY` ki ek copy **database backup se alag jagah** (password manager / secret manager) rakho. Ye leak hui to saari keys khul jayengi; kho gayi to saara stock aur bechi hui keys hamesha ke liye unreadable.
- Staging aur production ke liye alag keys.
- Verify: `npm run deploy:check-env` ([NETLIFY.md](NETLIFY.md) section 11) aur Admin > Configuration par koi "Missing" na ho.

**S2. Restricted database role lagao (APPLY)**

Abhi app table owner ban ke connect karta hai, jo audit log ko `TRUNCATE`/`ALTER` kar sakta hai.

1. Migrations owner role se chalao: `npm run db:migrate`.
2. Usi owner se: `npx prisma db execute --file prisma/roles.sql`. **Har migration ke baad dobara chalao.**
3. Runtime login SQL se banao (provider console se nahi): `CREATE ROLE licensehub_app_login LOGIN PASSWORD '<secret>' IN ROLE licensehub_app;`
4. App ka `DATABASE_URL` = is restricted login ka pooled string. Owner URL sirf deploy pipeline ke paas.
5. Verify: `src/server/db/roles.integration.ts` pass ho; restricted login se `DELETE FROM "AdminAuditLog"` par error `42501` aaye.

Poori vidhi: [NETLIFY.md](NETLIFY.md) section 10 B, [DATABASE.md](DATABASE.md).

**S3. `TRUSTED_PROXY_HOPS` sahi karo (CONFIG)**

Rate limiting client ka IP `X-Forwarded-For` se leta hai. Value kam ho to saare customers ek bucket mein (ek doosre ko lock); zyada ho to hamlavar apna IP forge kar sakta hai.
Netlify par `1`. Pehle deploy ke baad Admin > Configuration ka panel "Client address seen by rate limiting" bata deta hai ki ginti sahi hai ya nahi.

**S4. Fraud spend caps set karo (DECISION B9, phir CONFIG)**

```
FRAUD_FIRST_ORDER_CAP_CENTS=   # jis customer ne kabhi pay nahi kiya, uska pehla order isse upar nahi
FRAUD_DAILY_SPEND_CAP_CENTS=   # pichhle 24 ghante ke live orders + naya order isse upar nahi
```

Dono default mein **off** hain. Amount owner batayega; developer khud number na chune. Galat format daalne par commerce band ho jata hai aur Configuration page reason dikhata hai.
Verify: cap se upar ka order refuse ho (`orderCreationAbuse.integration.ts` dekho).

**S5. Admin MFA zaroori rakho (CONFIG)**

`ADMIN_MFA_REQUIRED` khaali chhodo (production mein apne aap required) ya `true`. Kabhi `false` mat karo production mein.
Verify: real HTTPS par ek baar poora sign-in (password → TOTP → recovery code ek baar chale, dobara refuse).

**S6. Stripe ke fraud tools on karo (CONFIG, Stripe dashboard)**

3-D Secure aur Radar rules Stripe ki taraf hain, is code mein nahi. Stripe dashboard mein Radar rules review karo. Restricted key (`rk_...`) use karo jiske paas sirf Checkout Sessions (read/write) aur Refunds (write) ho, taaki key leak hone par nuksaan kam ho.

**S7. CSP ko enforce karo (APPLY, staging ke baad)**

Abhi header `Content-Security-Policy-Report-Only` hai ([csp.ts](../src/server/security/csp.ts), [next.config.ts](../next.config.ts)).

1. Staging par kuch din chalao.
2. Logs mein `csp.violation` lines padho. Login ke peeche wale pages (account, checkout, admin) aur Stripe redirect zaroor chalao; ye abhi measure nahi hue.
3. Violations zero hon to header ka naam `Content-Security-Policy` karo.

Bachi kamzori: scripts ke liye `'unsafe-inline'`. Hatane ke liye nonce/hash policy chahiye jo prerendered shell (Cache Components) se takrati hai; alag decision.

**S8. Refund policy tay karo (DECISION B8, phir CONFIG)**

`REFUND_REVEALED_KEYS=deny` (default): jo key customer dekh chuka, uska refund refuse. `allow`: super admin refund kar sakta hai, key withdraw hoti hai.
"Key dekh li, phir refund maanga" wala fraud isi se rukta hai. [REFUNDS.md](REFUNDS.md).

**S9. Alerts aur jobs chalu karo (CONFIG)**

`OPS_ALERT_EMAIL` set karo aur paanchon jobs schedule karo (Part 3, step P6). Bina jobs ke expired holds release nahi honge aur integrity check nahi chalega.

**S10. Backup aur restore drill (APPLY)**

Nightly encrypted backup + monthly restore drill; restored DB par production `ENCRYPTION_KEY` ke saath ek key reveal karke dekho. [OPERATIONS.md](OPERATIONS.md).

## 2.4 Khule risks (jinka abhi code mein hal nahi)

| Risk | Halat | Kya chahiye |
|---|---|---|
| Stock-holding: ek verified customer limits ke andar 10 orders × 99 units 15 min ke liye hold kar sakta hai; kai accounts se zyada | Khula | Spend caps (S4) value ko rokte hain, quantity ko nahi. Per-customer reserved-units cap **NAHI BANA** |
| Dispute ke dauraan key customer ko dikhti rehti hai | Khula | DECISION D-09, phir provider-case handling mein chhota change |
| Account deletion nahi hai (export hai) | Khula | DECISION B5 (retention), phir deletion |
| `ENCRYPTION_KEY` rotation ki koi tool nahi | Khula | Rotation script **NAHI BANA**; tab tak key ki custody hi bachav hai |
| Third-party breached-password lookup | Offline list lagi hai | DECISION B11 agar k-anonymity API chahiye |

## 2.5 Naya code likhte waqt checklist

- [ ] Naya route `http.ts` ke gates se guzarta hai; admin route permission declare karta hai.
- [ ] Body ka har field validate; unknown field refuse.
- [ ] Price, total, tax, status client se kabhi nahi lete.
- [ ] Query customer id se scoped; doosre ka record `404` (`403` nahi, taaki id ka astitva na pata chale).
- [ ] Response `select` se bana; poora DB row kabhi return nahi.
- [ ] Log mein key, token, password, email body, poora request body nahi.
- [ ] Paisa ya stock badalne wala kaam: ek transaction, order lock, idempotency key.
- [ ] Abuse ho sakta ho to naya limiter `DEFAULT_LIMITS` mein.
- [ ] Naya secret: `.env.example` mein sirf naam + comment, value nahi; `envCheck.ts` mein check.

---

# Part 3: Payment aur product purchase

## 3.1 Concept

LicenseHub khud card nahi leta. Customer ko payment provider (Stripe) ke page par bheja jata hai, aur Stripe baad mein server ko ek signed message (**webhook**) bhejta hai ki paisa aa gaya. Order tabhi "paid" hota hai.

```
Browser                      LicenseHub server                     Stripe
   │  basket mein add  ─────▶ price server record se snapshot
   │  /checkout        ─────▶ tax quote (POST /api/cart/quote)
   │  Place order      ─────▶ POST /api/orders   → order + keys reserved (15 min)
   │                   ─────▶ POST /api/payments → Checkout Session ────────▶
   │  ◀──── redirectUrl ──────
   │  card details ─────────────────────────────────────────────────▶ (3-D Secure yahin)
   │                          ◀──── webhook: checkout.session.completed ─────
   │                          verify signature → order paid → staff review ka intezaar
   │                          (key assign NAHI, licence email NAHI; "payment received" mail jaati hai)
   │  /checkout/return ─────▶ GET /api/orders/<id> (har 2 s poll) → "payment received, team review kar rahi hai"
   │  Staff: /admin/orders/<id> ▶ har line ki key chunta hai → POST /api/fulfilment → assigned
   │                          → invoice number → "licence ready" email queued
   │  Account > Orders ─────▶ reveal → key dikhti hai (approval ke baad hi)
```

## 3.2 Order ke status

```
pending → payment_pending → paid → processing → fulfilled → completed
   │            │             └──────────┴─────────┴────→ refunded / partially_refunded
   └→ cancelled └→ failed / cancelled
```

`cancelled`, `refunded`, `failed` final hain. Liya hua paisa sirf refund se wapas jata hai. Har badlav `OrderStatusEvent` mein. Rules: [status.ts](../src/server/commerce/status.ts), [order.ts](../src/server/commerce/order.ts).

## 3.3 Code kahan hai

| Kaam | File |
|---|---|
| Checkout page, return page | `src/app/(store)/checkout/page.tsx`, `src/app/(store)/checkout/return/page.tsx` |
| Basket (server cart) | `src/components/basket`, [carts.ts](../src/server/repositories/carts.ts) |
| Order banana (re-price, tax, coupon, reserve) | [orders.ts](../src/server/repositories/orders.ts#L139) `createOrderFromCart` |
| Payment shuru | [payments.ts](../src/server/repositories/payments.ts#L71) `startPayment` |
| Webhook event apply (fulfil nahi karta) | [payments.ts](../src/server/repositories/payments.ts#L239) `processProviderEvent`, `settleProviderEvent` |
| Staff key chunke fulfil karta hai (akela raasta) | [licences.ts](../src/server/repositories/licences.ts) `fulfilOrder`, `POST /api/fulfilment` |
| Provider interface | [payment.ts](../src/server/commerce/payment.ts) `PaymentProvider` |
| Stripe adapter (SDK nahi, seedha `fetch`) | [providers/stripe.ts](../src/server/commerce/providers/stripe.ts) |
| Fake provider (sirf development) | [providers/fake.ts](../src/server/commerce/providers/fake.ts) |
| Tax | [tax.ts](../src/server/commerce/tax.ts) |
| Refund ledger | [refunds.ts](../src/server/repositories/refunds.ts), [refund.ts](../src/server/commerce/refund.ts) |
| Route handlers | [handlers.ts](../src/server/services/handlers.ts) |
| Jobs | `src/server/jobs/*`, endpoint `src/app/api/internal/jobs/[name]/route.ts` |
| Config (env padhna) | [config.ts](../src/server/commerce/config.ts) |

## 3.4 Purchase ke niyam jo yaad rakhne hain

- **Login + verified email zaroori.** Guest checkout nahi hai (B10).
- **Price move ho to chup-chaap re-price nahi hota.** Customer ko "Update my basket to the current prices" dabana padta hai.
- **Tax rule ke bina order nahi banta** (`tax_unavailable`). Koi rate code mein built-in nahi; sab `TAX_RULES_JSON` se. Checkout ki country list bhi wahi se aati hai.
- **Consent zaroori:** terms aur withdrawal notice ke current version order par store hote hain ([legal.ts](../src/lib/legal.ts), abhi placeholder).
- **Order par snapshot:** product naam, SKU, price, tax rate, address order par copy hote hain. Product baad mein badle ya delete ho, order nahi badalta.
- **Hold:** order par 15 min; payment shuru hone par `PAYMENT_HOLD_MINUTES` (30 se 120) + 3 min. Stripe page hold se pehle expire hota hai.

## 3.5 Step by step: local par poora flow chalana (fake provider)

1. Step 0 ka setup karo (`db:dev`, `db:fixtures`, `dev`).
2. Fixture customer se sign in karo (credentials `db:fixtures` ke output aur [README.md](../README.md) mein).
3. `fixture-office-suite` basket mein daalo, `/checkout` par country `XX` chuno, consent do, **Place order and pay**.
4. `/dev/fake-checkout` khulega: **pay**, **decline** ya **cancel** chuno. Ye page production mein `404` deta hai.
5. Pay ke baad `/checkout/return` "payment received" dikhaye (licence ready nahi: koi key assign nahi hui). Admin mein order kholo, key chuno aur approve karo; tab Account > Orders mein key reveal hogi.
6. Admin mein dekho: `/admin/orders` (paid, approve ke baad fulfilled), `/admin/inventory` (available 1 kam), `/admin/licences/assignments`.
7. Decline aur cancel bhi chalao: order fail/cancel ho aur key wapas `available`.

Yahi sab automated: `npm run e2e:checkout`.

## 3.6 Step by step: Stripe test mode (local)

Poori vidhi commands ke saath: [PAYMENTS-STRIPE.md](PAYMENTS-STRIPE.md) "Local Stripe test-mode run". Saar:

1. Alag disposable database chalao aur usme fixtures daalo (roz wala `.dev-db` mat chhedo).
2. Stripe CLI install karo, `stripe login`, phir `stripe listen --forward-to localhost:3000/api/payments/webhook/stripe` (12 events ke saath). Ye ek `whsec_...` secret dega.
3. `.env.development.local` (git-ignored) banao:

   ```
   PAYMENT_PROVIDER=stripe
   PAYMENT_SECRET_KEY=sk_test_...
   PAYMENT_WEBHOOK_SECRET=whsec_...
   PAYMENT_HOLD_MINUTES=30
   ```

4. `npm run dev` restart; Admin > Configuration par **Stripe, test mode** dikhna chahiye.
5. Ye checklist chalao:

   | Test | Card / action | Expected |
   |---|---|---|
   | Safal payment | `4242 4242 4242 4242` | Order paid, staff review ka intezaar, koi key assign nahi. Staff key chunke approve kare tab fulfilled, key reveal hoti hai, invoice bana |
   | Declined | `4000 0000 0000 0002` | Order paid nahi; key stock mein wapas |
   | 3-D Secure | `4000 0027 6000 3184` | Challenge ke baad paid |
   | Page chhod dena | Stripe page par back/cancel | Basket restore, session Stripe par expire, key wapas |
   | Full + partial refund | Admin > Orders | Refund `succeeded` sirf Stripe ke webhook ke baad |
   | Webhook dobara bhejna | Stripe dashboard se resend | "duplicate" report ho, kuch na badle |

6. Khatam hone par `.env.development.local` delete karo (fake provider wapas) aur disposable DB folder hatao.

## 3.7 Step by step: production / staging par chalu karna

Poora runbook: [NETLIFY.md](NETLIFY.md) section 10. Kram:

**P1. Decisions aur accounts (DECISION)**: iske bina aage mat badho.
- B1: Stripe account + Stripe se **likhit** confirmation ki licence-key resale allowed hai.
- B2: SMTP provider + sending domain (SPF, DKIM, DMARC).
- B3: Seller ki legal details → Admin > Settings.
- B4: Terms, privacy, withdrawal/refund text vakeel se → [legal.ts](../src/lib/legal.ts) mein text + version strings badlo.
- B5: Tax rules accountant se → `TAX_RULES_JSON` + har product par tax class.

**P2. Database:** managed PostgreSQL, migrations, `roles.sql`, restricted login (Part 2, S2), `npm run db:seed`, pehla admin.

**P3. Environment variables** (host dashboard mein, secrets mark karke):

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_SITE_URL` | exact `https://` origin |
| `DATABASE_URL` | restricted login ka pooled string |
| `ENCRYPTION_KEY`, `JOBS_SECRET` | Part 2, S1 |
| `TRUSTED_PROXY_HOPS` | Netlify par `1` |
| `PAYMENT_PROVIDER` | `stripe` (production mein `fake` refuse hota hai) |
| `PAYMENT_SECRET_KEY`, `PAYMENT_WEBHOOK_SECRET` | Stripe se |
| `PAYMENT_HOLD_MINUTES` | 30 se 120; khaali = 30 |
| `TAX_RULES_JSON` | accountant se |
| `SMTP_URL`, `MAIL_FROM` | mail provider se |
| `OPS_ALERT_EMAIL`, `SUPPORT_ALERT_EMAIL` | jo inbox koi padhta ho |
| `REFUND_REVEALED_KEYS`, `FRAUD_*` | owner ke decision ke hisaab se |
| `COMMERCE_ENABLED` | pehle deploy mein **unset** |

Sab variables ka matlab: [.env.example](../.env.example).

**P4. Deploy 1 (commerce off).** Verify: `GET /api/health` 200 `database:true`; Admin > Configuration par database, site address, encryption, scheduler mein koi "Missing" nahi.

**P5. Stripe webhook endpoint:** `https://<domain>/api/payments/webhook/stripe`, ye 12 events:
`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`,
`refund.created`, `refund.updated`, `refund.failed`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`,
`charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`. Signing secret → `PAYMENT_WEBHOOK_SECRET`.

**P6. Jobs schedule karo.** App mein koi timer nahi; host ka scheduler `POST /api/internal/jobs/<name>` ko `Authorization: Bearer <JOBS_SECRET>` ke saath bulata hai.

| Job | Kitni baar | Kaam |
|---|---|---|
| `sendEmails` | har minute | Outbox ke emails bhejna |
| `releaseExpiredReservations` | har minute | Hold khatam → order cancel, keys wapas stock |
| `settleStalePayments` | har 5 min | Webhook kho gaya ho to Stripe se poochna |
| `checkIntegrity` | har ghante | Invariants check |
| `alertOperators` | har 15 min | Low stock, naye tickets, ruke hue jobs ka alert |

Netlify ke scheduled functions `netlify/functions/jobs-*.mts` mein pehle se hain. Verify: Admin > System > Jobs par paanchon ke runs dikhen. [JOBS.md](JOBS.md).

**P7. Test product banao** (Part 1, 1.4 aur 1.5), keys aisi strings jisme `TEST` likha ho.

**P8. Deploy 2:** `COMMERCE_ENABLED=true`. Admin > Configuration par **Stripe, test mode**. 3.6 wali checklist yahan dobara chalao, saath mein: verification email, "licence ready" email aur invoice sach mein aaye.

**P9. Live:** test keys ki jagah `sk_live_...` aur live webhook secret; asli stock import; owner sign-off [PRODUCTION-COMMERCE-CHECKLIST.md](PRODUCTION-COMMERCE-CHECKLIST.md) se.

## 3.8 Jab kuch gadbad ho (failure paths, sab BANA HAI)

| Situation | Apne aap kya hota hai | Insaan ko kya karna hai |
|---|---|---|
| Customer ne payment shuru hi nahi kiya | 15 min baad order cancel, keys wapas | Kuch nahi |
| Customer Stripe page se laut aaya | Basket restore, Stripe session expire, keys wapas | Kuch nahi |
| Webhook kho gaya | `settleStalePayments` Stripe se pooch ke apply karta hai | Kuch nahi |
| 24 ghante tak settle nahi | Payment + order failed, customer ko mail, exception `payment_stale` | Exception bole to Stripe mein dekho |
| Fail/cancel order par paisa aa gaya | Full refund, key nahi, exception `late_capture` | Refund fail ho to resolve karo |
| Staff ke approve karne par stock kam | Customer ko "short delay" mail, exception `fulfilment_failed` | Restock + dobara approve (key khud chuno) |
| Refund ka jawab Stripe se saaf nahi (timeout) | Refund `failed/unknown`; us payment par naya refund block | Wahi refund **retry** karo (same idempotency key, double refund nahi hoga) |
| Stripe dashboard se seedha refund / dispute | "Provider case" banta hai, refunds hold, ops ko mail | Admin > Exceptions se case dekho aur release karo |

Details: [ORDER-LIFECYCLE.md](ORDER-LIFECYCLE.md), [REFUNDS.md](REFUNDS.md).

## 3.9 Agar Stripe ki jagah doosra provider lagana ho (NAHI BANA)

1. `src/server/commerce/providers/<naam>.ts` banao jo `PaymentProvider` implement kare: `createCheckout`, `retrievePayment`, `refundPayment`, `verifyWebhook`.
2. Use [providers/index.ts](../src/server/commerce/providers/index.ts) mein register karo.
3. [config.ts](../src/server/commerce/config.ts) aur [envCheck.ts](../src/server/deploy/envCheck.ts) mein naya provider key allow karo.
4. `stripe.test.ts` aur `stripe.integration.ts` jaise tests likho: signature verify, replay, duplicate event, amount mismatch, refund idempotency.

Order, payment aur refund ka baaki code provider ko sirf ek key aur provider ki payment id se jaanta hai, to wahan badlav nahi chahiye.

---

# Poora kaam ek nazar mein (kram se)

| # | Kaam | Type | Kiske paas |
|---|---|---|---|
| 1 | Local par poora flow chala ke samjho (Step 0, 3.5) | — | Developer |
| 2 | Decisions B1 se B9 owner se lo | DECISION | Owner / vakeel / accountant |
| 3 | Secrets banao, custody tay karo (S1) | CONFIG | Developer + owner |
| 4 | DB + restricted role (S2, P2) | APPLY | Developer |
| 5 | Env variables, deploy 1, health check (P3, P4) | CONFIG | Developer |
| 6 | Stripe webhook + jobs schedule (P5, P6) | CONFIG | Developer |
| 7 | `TRUSTED_PROXY_HOPS` verify (S3), MFA verify (S5) | CONFIG | Developer |
| 8 | Test product + test keys, deploy 2, Stripe test checklist (P7, P8) | APPLY | Developer |
| 9 | Fraud caps, refund policy, Radar (S4, S6, S8) | DECISION + CONFIG | Owner + developer |
| 10 | CSP enforce (S7), backup drill (S10) | APPLY | Developer |
| 11 | Asli suppliers, prices, stock (L1) | DECISION + data | Owner + admin |
| 12 | Live keys, owner sign-off (P9) | APPLY | Owner |

Har code change ke baad: `npm run typecheck`, `npm run lint`, `npm run test:all`.

## Aur padhne ke liye

| Vishay | Document |
|---|---|
| Commerce ka poora design | [COMMERCE-ARCHITECTURE.md](COMMERCE-ARCHITECTURE.md) (payment section purana hai; Stripe ab bana hua hai) |
| Admin console, permissions, import rules | [ADMIN.md](ADMIN.md) |
| Checkout, coupons | [CHECKOUT.md](CHECKOUT.md) |
| Stripe aur SMTP | [PAYMENTS-STRIPE.md](PAYMENTS-STRIPE.md) |
| Security audit aur bache risks | [SECURITY-AUDIT.md](SECURITY-AUDIT.md) |
| Deploy runbook | [NETLIFY.md](NETLIFY.md) |
| Decisions ki poori list | [NEXT_DEVELOPMENT_PHASES.md](NEXT_DEVELOPMENT_PHASES.md) "Decision register" |
