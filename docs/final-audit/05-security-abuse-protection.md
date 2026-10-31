# 05 — Security and abuse protection

**Scope.** Protection against malicious crawlers and scrapers (including AI crawlers), automated account abuse, DDoS and
resource exhaustion, code injection, script attacks, information leakage, and the fraud that starts once licences are sold.

**Method.** Code review of every request entry point, plus live probes against a production build (`next start`) with a
seeded database. Results marked **Verified** were observed on that build. **Code** means confirmed by reading the source.

Severity: **Critical** · **High** · **Medium** · **Low**. A **Must before commerce** tag marks items that only matter once
licences are sold, and must be done before then.

## 1. Protection map: what is already in place

| Threat | Protection in the app | Status |
|---|---|---|
| SQL injection | Prisma parameterised queries everywhere. Raw SQL uses tagged templates (`$queryRaw\`…${v}\``), so values are always parameters. There is no `$queryRawUnsafe`, `$executeRawUnsafe` or `Prisma.raw`. | Code: grep of `src` and `scripts` |
| Stored and reflected XSS | React escapes every rendered value. There is no `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `new Function` in `src`. Customer names refuse markup (`<img src=x onerror=…>` was rejected). Admin-entered URLs pass `safeHttp()` before they become links, and open with `rel="noopener noreferrer nofollow"`. | Verified + Code |
| CSRF | Every mutating API request must carry an `Origin` equal to `NEXT_PUBLIC_SITE_URL`, and JSON-only bodies are required. Cookies are `SameSite=Lax` (customer) or `Strict` (admin). | Verified (403 without Origin) |
| Clickjacking | `X-Frame-Options: DENY` on every route. | Verified |
| Session theft | `HttpOnly`, `Secure` and `__Host-` cookies. Tokens are stored as SHA-256 hashes, rotated at sign-in, and revocable on the server. `document.cookie` was empty after sign-in. | Verified |
| Open redirect | Admin `next=` is limited to `/admin…`. Customer `next` goes through `safeNext()`, which refuses `//` and `/\`. | Code |
| Brute force and credential stuffing | Rate limits per address and per email, with admin sign-in counted separately (post-fix). scrypt runs only after the limit check passes. | Verified (429 after 10 tries with a rotated `X-Forwarded-For`) |
| Account enumeration | Constant-time sign-in for unknown emails. Forgot-password always returns the same 202. Registration's `409 email_taken` is the one known residual, and it is rate-limited. | Code |
| Authorisation bypass | Every admin page and API checks the database session and an RBAC permission. A test fails if any admin route is left open. The proxy cookie check is optimistic only. | Code + tests |
| Mass assignment | Strict body parsers refuse unknown keys and server-owned fields (price, total, role…). | Code |
| Prototype pollution | Parsed bodies are only read through key allow-lists. No deep merge of user input. | Code |
| ReDoS | Input regexes are anchored and linear, and input lengths are capped (`q` 80 characters, ids 120). | Code |
| SSRF | The server never fetches a user-supplied URL. `next/image` has no `remotePatterns`, so it optimises local images only. | Code |
| Licence key exposure | AES-encrypted at rest. Revealed only to the owner, rate-limited, logged before decryption, never logged and never cached. | Code + integration tests |
| Webhook forgery and replay | HMAC over the raw body, verified before parsing. An event ledger rejects replays. | Code + tests |
| Information leakage | Generic error bodies, redacted logs, no source maps served (`.map` returns 404), and the dev outbox returns 404 in production. | Verified |
| Supply chain | Lockfile pinned. `npm audit` shows 0 advisories in production dependencies, and npm's `allowScripts` gates install scripts. | Verified |

The application layer is solid. **The main gaps are at the edge**: nothing in front of the app absorbs bots or floods.
There is also no CSP, and request bodies are fully buffered before their size is checked.

For the per-endpoint access inventory and the database's own exposure, see [06-api-database-exposure.md](06-api-database-exposure.md).

## 2. Findings

### S1. No edge protection: bot management, WAF, DDoS absorption — High (deployment)
- **Evidence:** Verified. Public pages are served with `Cache-Control: private, no-cache, no-store` because they stream per request (Partial Prerendering), so a CDN cannot cache them and **every** bot or flood request reaches Node and then PostgreSQL. The only limits are in-app sign-in, payment and reveal limiters, which are database-backed, so each counted request is itself a database write. Catalogue reads, search (`/products?q=`), `/api/catalogue/lookup` (up to 100 ids, unauthenticated), the sitemap and every page have no request limit.
- **Impact:** a modest HTTP flood, or an aggressive scraper, can saturate the Node process and the database pool (pg default: 10 connections), and that takes the storefront and the admin console down together.
- **Fix (in order of value):**
  1. Put the site behind a CDN/WAF with DDoS protection and **bot management** (Cloudflare, AWS WAF + Shield, Fastly, or Vercel Firewall). Turn on managed rules for the OWASP Top 10 and known bad bots.
  2. **Edge rate limits:** for example 60 req/min per IP on `/products*`, 30 req/min on `/api/catalogue/lookup`, 10 req/min on `/api/auth/*` and `/api/admin/auth/*`, and a challenge (JS or managed challenge) when they are exceeded.
  3. Serve the static shell from the CDN. The shell is already prerendered (`x-nextjs-prerender: 1`). Check the host's support for Partial Prerendering caching, or move public catalogue pages to fully cached `"use cache"` output so HTML can carry `s-maxage`.
  4. Size the database pool explicitly and add a statement timeout, so a flood fails fast instead of queueing.

### S2. Malicious crawlers, scrapers and AI crawlers — Medium
- **Evidence:** `robots.txt` (added in the fix commit) allows everything except private paths and has no AI-crawler rules. Prices and the whole catalogue can be scraped through `/api/catalogue/lookup` and the sitemap. There is no bot detection.
- **Context:** `robots.txt` is a request, not a control. Polite crawlers (GPTBot, ClaudeBot, Google-Extended, CCBot, PerplexityBot) honour it; scrapers do not.
- **Fix:**
  - Decide the policy (allow search engines, decide on AI training crawlers). If blocking, add `rules` for `GPTBot`, `ClaudeBot`, `CCBot`, `Google-Extended`, `PerplexityBot`, `Bytespider`, `Amazonbot`, `meta-externalagent` in `src/app/robots.ts`.
  - Enforce at the edge: verified-bot allow-listing (reverse-DNS checked Googlebot and Bingbot), and challenge or block unverified agents that claim to be crawlers, headless browsers and data-centre ASNs on high-rate paths.
  - Once real prices exist, consider requiring a same-site `Origin`/`Sec-Fetch-Site` on `/api/catalogue/lookup` (it is only called by the site's own JS) and rate-limit it.

### S3. Automated account abuse: fake registrations, credential stuffing — Medium
- **Evidence:** Code. Registration and sign-in have no human challenge (CAPTCHA/Turnstile) and no honeypot. Limits are 10 registrations per hour per address and 20 sign-ins per 15 minutes per address. A botnet with many addresses stays under the address limits. The per-email limit protects individual accounts but not mass stuffing across many accounts.
- **Fix:** add an invisible challenge (Cloudflare Turnstile, hCaptcha or reCAPTCHA v3) to register, sign-in after failures, forgot-password and admin sign-in, verified **server-side** inside the route spec. Add a hidden honeypot field. Check passwords against breached lists (HIBP k-anonymity) at registration and change. Alert on sign-in failure spikes.

### S4. Admin console is publicly reachable and has no MFA — High (before go-live)
- **Evidence:** Code. `/admin` is open to the internet. The only factor is a password. A super_admin can change prices, supplier mappings and administrators, and import licence keys.
- **Fix:** TOTP or WebAuthn MFA for administrators (checklist item). In addition, restrict `/admin` and `/api/admin` at the edge (IP allow-list, VPN, or SSO / Zero-Trust access such as Cloudflare Access). Alert on every admin sign-in from a new address.

### S5. No Content-Security-Policy: script-injection blast radius — Medium
- **Evidence:** Verified. There is no `Content-Security-Policy` header (M2 in [02](02-review-findings.md)). No XSS was found, but without a CSP any future bug, or a compromised dependency, can run script, read page data (prices, order details, revealed keys on screen) and act as the signed-in user.
- **Fix:** a nonce-based CSP generated in `src/proxy.ts`: `default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`. A nonce makes those pages request-time, so start with `/admin`, `/account` and the future checkout and reveal pages. Start in `Content-Security-Policy-Report-Only` and add a report endpoint. Add `Cross-Origin-Opener-Policy: same-origin`.

### S6. Request bodies are fully buffered before the size check — Medium
- **Evidence:** Verified. A **50 MB** JSON body to `/api/auth/login` was read in full and then refused (400). The webhook read it in full before answering 413. `readJson` calls `request.text()` and measures afterwards (`src/server/commerce/http.ts:47-51`), and route handlers have no framework body limit. Requests without a valid `Origin` are refused before reading, but a bot can send any `Origin` it likes.
- **Impact:** a few concurrent large uploads can exhaust Node memory (cheap application-layer DoS).
- **Fix:** reject on `Content-Length` greater than the cap before reading, and read the stream with a running byte count that aborts at the cap (it applies to `readJson` and the webhook). Also set a body-size limit at the proxy or CDN (for example 64 KB for `/api/*`, 2 MB for the licence import).

### S7. Framework fingerprinting — Low
- **Evidence:** Verified. Responses carry `X-Powered-By: Next.js`, which helps automated scanners target framework CVEs.
- **Fix:** set `poweredByHeader: false` in `next.config.ts`. Keep Next patched (subscribe to its security advisories).

### S8. Email abuse once a provider is connected — Medium (before B1 ships)
- **Evidence:** Code. `resend-verification` has no rate limit (signed-in only). Forgot-password is limited per address and per email. The future email sender will build links from a token.
- **Fix:** rate-limit resend (per session and per account per day). Build every link from the configured `NEXT_PUBLIC_SITE_URL`, **never** from the request `Host` header (host-header poisoning of reset links). Set SPF, DKIM and DMARC for the sending domain.

### S9. Rate-limit store is in the main database — Low
- **Evidence:** Code. Each limited request does an `INSERT … ON CONFLICT` on `RateLimitBucket`. Under a distributed flood on the sign-in routes this adds write load to the same database that serves the shop.
- **Fix:** acceptable at current scale once edge limits (S1) exist. At higher scale, move counters to Redis or the edge.

### S10. Licence fraud and payment abuse (carding) — High, Must before commerce
Card testers and resellers target instant-delivery digital goods first, so these controls are needed before ordering opens:
- **Card testing:** use the payment provider's fraud tools (Stripe Radar or equivalent), velocity limits on orders per account, card and address, a challenge on checkout, and 3-D Secure for EU (SCA) by default.
- **Delayed or reviewed delivery** for first orders, high-value baskets or risky signals, so a key is not revealed before payment risk is known. Revealing a key cannot be undone.
- **Chargeback handling:** revoke the licence on dispute (the lifecycle supports `revoked`), and record the withdrawal consent (U4) as evidence.
- **Reveal scraping:** the reveal limit is per session (30 per 10 minutes). Add alerting on unusual reveal volume per account.
- **Anonymous cart creation** (`POST /api/cart`) has no limit. It is gated off today, but it can fill the `Cart` table once commerce is on. Rate-limit it per address.

### S11. Logging and detection — Medium
- **Evidence:** Code. Structured JSON logs with redaction exist (`src/server/logger.ts`), but there is no shipping, alerting or security dashboard.
- **Fix:** ship logs to a SIEM or log service, and alert on: spikes in `rate_limited`, `request.origin_refused`, `licence.reveal_denied`, `payment.event.rejected`, admin sign-in failures and new admin sessions; 5xx rate; and database pool saturation.

### S12. Future-proofing notes — Low
- **CSV/formula injection:** no export exists today. Any future CSV export of customer or order data must prefix cells that start with `= + - @` with `'`.
- **JSON-LD (U23):** when it is added, serialise with `JSON.stringify(...).replace(/</g, "\\u003c")`, because it goes into a `<script>`.
- **Admin-entered rich text:** keep descriptions as plain text. If Markdown or HTML is ever allowed, sanitise it server-side (DOMPurify / sanitize-html) **and** rely on the CSP.
- **Dependencies:** run `npm audit --omit=dev` in CI and enable Dependabot or Renovate.

## 3. Prioritised hardening plan

| When | Items |
|---|---|
| Before any public deploy | S1 (CDN/WAF + edge rate limits), S7 (`poweredByHeader: false`), S6 (body caps at edge and in `readJson`), S4 (restrict `/admin` at the edge) |
| Before accounts go live | S3 (Turnstile + honeypot + breached passwords), S4 (admin MFA), S5 (CSP on `/admin` and `/account`), S8, S11 |
| Before commerce | S10 in full, S5 extended to checkout and reveal, S2 enforcement on price endpoints, and a third-party penetration test |

## 4. Verification commands used

Run these against a local `next start` with `npm run db:dev`:

```bash
curl -sI http://localhost:3000/
```

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/api/dev/outbox
```

```bash
node -e 'process.stdout.write(JSON.stringify({email:"a".repeat(5e7)}))' | curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" -H "Origin: http://localhost:3000" -H "Content-Type: application/json" --data-binary @- http://localhost:3000/api/auth/login
```

```bash
for i in $(seq 1 12); do curl -s -o /dev/null -w "%{http_code} " -H "Origin: http://localhost:3000" -H "Content-Type: application/json" -H "X-Forwarded-For: 10.9.9.$i" -d '{"email":"someone@example.test","password":"wrong-password-x"}' http://localhost:3000/api/admin/auth/login; done
```
