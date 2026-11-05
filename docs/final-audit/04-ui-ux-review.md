# 04 — UI/UX review

**Method.** I ran a production build (`next start`) against a seeded database. I walked the storefront at desktop width (800 px pane) and at
mobile width (375 × 812 emulated), registered a customer account, signed in to the admin console, and read the page text,
the accessibility attributes and the HTML a crawler receives. The review is written from the point of view of a buyer
deciding whether to trust this site with a payment for a software licence.

Severity: **High** (blocks a buyer, or a legal or trust problem) · **Medium** (friction or confusion) · **Low** (polish).
A **Must before commerce** tag marks items that only matter once ordering opens, and they must be done before it does.

## What already works well

- Clear dark storefront with a consistent visual system. Cards always state licence type, platform and publisher. Reference
  products say plainly that they cannot be ordered, and no fake prices or fake stock are shown.
- Server-rendered content. Product text is in the HTML without JavaScript, so it works for crawlers, slow devices and assistive tech.
- No horizontal scroll at 375 px. The search bar and basket stay reachable on mobile, and there is a mobile menu.
- Keyboard and screen-reader basics: a skip link, `lang="en"`, a single `h1` per page, every image has `alt`, decorative artwork
  is `aria-hidden`, the show-password toggle has `aria-label` and `aria-pressed`, form errors are in a `role="alert"` region,
  the hero slider has a pause control, and animations respect `prefers-reduced-motion`.
- Forms: correct `autocomplete` (`name`, `email`, `new-password`), a 12-character minimum with a helpful hint, and
  server-side validation that refuses markup in names.
- Admin console: separate light theme, a clear "PRODUCTION / Commerce OFF" status, filters on every list, a return to the
  requested page after sign-in, and copy that says which data is never shown (keys, tokens).

## Findings

### Trust, legal and purchase information (licence buyers check these first)

| # | Sev | Finding | Evidence | Recommendation |
|---|---|---|---|---|
| U1 | High | **No legal or company information anywhere.** The footer shows no company name, address, VAT ID, contact email, terms, privacy policy or refund/withdrawal policy. A cookie *consent banner* is **not** needed today: the only cookies are the session cookies, the only storage is the basket, wishlist, compare and navigation state the user asks for, and there are no analytics or third-party scripts (verified by a code scan). The privacy policy must still describe all of these, and a consent banner becomes necessary the moment analytics or marketing tags are added. The `site.ts` legal fields are all `null`. For a licence reseller this is the first trust signal buyers look for, and in the EU it is a legal requirement (imprint, privacy notice). | `src/lib/site.ts:19-23`; footer text | Add `/legal`, `/privacy`, `/terms`, `/refunds` pages and the company block in the footer (business content, B2). |
| U2 | High | **Prices are shown without VAT** ("Prices excl. VAT"). EU consumer-pricing rules require consumer prices to include VAT. Showing net prices is only acceptable for B2B-only sales. | Listing header; `help` page "Prices and VAT" | Decide B2C vs B2B. For B2C, show gross prices with "incl. VAT", and show net only for verified business buyers. **Must before commerce.** |
| U3 | High | **Product pages lack what a licence buyer needs before paying.** Acrobat Pro shows only licence type and platform. Missing: delivery method and time (key by email / in account, instant?), activation and redemption steps, region lock, seats/devices, term and renewal, system requirements, whether it is new or a transferred licence, and proof of authorised resale. | `/products/adobe-acrobat-pro` page text | Add a "What you get" block (delivery, activation, region, seats, term) and a link to the authorised-reseller statement. The data model already holds region, devices, users and term. **Must before commerce.** |
| U4 | High | **Right of withdrawal for digital content.** EU buyers must explicitly consent to immediate delivery and acknowledge that they lose the 14-day withdrawal right before a key is revealed. There is no step for this. | Checkout UI not built; reveal API has no consent record | Add a consent checkbox at checkout, store the consent on the order, and show it in order history and the confirmation email. **Must before commerce.** |
| U5 | Medium | **Registration has no link to terms or the privacy policy**, and there is no consent line. | `/register` | Add "By creating an account you agree to … and have read the privacy policy" with links. |
| U6 | Medium | **Account verification is a dead end.** The account page says "Not verified. Send a verification link", but no email is ever delivered in production (B1). | `/account` | Hide the prompt until an email provider is live, or deliver mail first. |

### Copy and consistency

| # | Sev | Finding | Evidence | Recommendation |
|---|---|---|---|---|
| U7 | Medium | **Stale copy contradicts the product.** "There are no customer accounts yet" appears on the help and wishlist pages, but accounts exist. | `src/app/(store)/help/page.tsx:65`, `src/app/(store)/wishlist/page.tsx:20` | Update the copy. Also say clearly that the basket, wishlist and compare list stay on this device even when signed in (see U9). |
| U8 | Low | Mixed spelling: the hero says "licenses" and the rest of the site says "licences". The site meta description uses "licenses" too. | Home hero, `<meta name="description">` | Choose British English throughout, and set `lang="en-GB"`. |
| U9 | Medium | **The basket, wishlist and compare list are browser-only, even for signed-in users**, so a customer who signs in on another device loses them. The server cart API exists but is not wired to the UI. | `src/lib/basket/browserStore.ts` | Sync to the server cart once the user signs in (the merge logic exists in `cartMerge.ts`). **Must before commerce.** |
| U10 | Low | The result line "Showing 6 of 49 products for 'office'" reads as if 49 match. It means 6 results out of 49 in the catalogue. | `/products?q=office` | "6 results for 'office'". |
| U11 | Low | The product page repeats "Not yet available to order" twice (status line and disabled button). | Product buy box | Keep the explanation, and make the button "Unavailable" or hide it. |
| U12 | Low | `/account/orders` and `/account/addresses` titles lose the " · LicenseHub" suffix, because `account/layout.tsx` sets a plain `title` instead of a template. | Tab titles | Use `title: { default: "Your account", template: "%s · LicenseHub" }`. |

### Forms and errors

| # | Sev | Finding | Evidence | Recommendation |
|---|---|---|---|---|
| U13 | Medium | **Error messages are raw API strings, shown above the form**: "name contains characters that are not allowed", "password must be at least 12 characters". The fields are not marked `aria-invalid` and are not linked to their message. | `/register` after a failed submit | Map error codes to friendly per-field messages, place them under the field, and set `aria-invalid` and `aria-describedby`. |
| U14 | Low | The name field refuses `<` and `>` but does not say which characters are allowed. | Same | Say "letters, spaces, hyphens and apostrophes". |
| U15 | Low | No "remember me" or session note. Customer sessions last 30 days, which is fine, but nothing tells users on a shared computer to sign out. | Sign-in | Add a short note, or a "this is a shared device" option with a shorter session. |

### Mobile, accessibility and performance

| # | Sev | Finding | Evidence | Recommendation |
|---|---|---|---|---|
| U16 | Medium | **Touch targets below 24 px**: the utility bar links (16 px tall) and the footer links (19 px) at 375 px width. This fails WCAG 2.2 SC 2.5.8 (target size). | Measured in the browser | Give inline links `py-1.5` or more on small screens. |
| U17 | Medium | **The product page is fully streamed.** The first paint is an empty grey box until the data arrives, with no skeleton of title, price or buy box. On slow networks the page looks broken. | `/products/[slug]` first screenshot | Use a skeleton that matches the layout. With cached reads (M1 fix) the content is usually immediate anyway. |
| U18 | Low | **10 font files preloaded on every page** (IBM Plex Sans, Serif and Mono, several weights). This costs bandwidth on mobile and competes with the LCP image. | `Link:` response header | Preload only the regular and bold Sans; load Serif and Mono without preload. |
| U19 | Low | The filter bar needs an explicit **Apply** click, and nothing shows that a filter changed but has not been applied. | `/products` | Apply on change, or highlight Apply when the selection differs from the URL. |
| U20 | — | **Verified pass.** I measured colour contrast on the real backgrounds: `text-fg-subtle` at 12 px has a minimum of 5.49:1, `text-fg-muted` 7.47:1, `text-primary` 7.7:1, and `text-fg` 16.4:1. All are above the 4.5:1 WCAG AA requirement. | In-page measurement on `/products` (axe could not decide contrast because of gradient backgrounds) | None |

### Automated accessibility audit (axe-core 4.10.2, WCAG 2.0/2.1/2.2 A and AA + best practice)

Run on the production build: `/`, `/products`, `/products/adobe-acrobat-pro`, `/publishers/microsoft`, `/categories`,
`/compare`, `/help`, `/login`, `/register` and `/admin/login`. Admin sign-in had no violations. The storefront
violations are few and each one is a single template, so every fix applies site-wide:

| # | Sev | axe rule (impact) | Where | Fix |
|---|---|---|---|---|
| U26 | Medium | `list` (serious): a `<ul>` directly contains elements with `role="group"`, so screen readers mis-announce the list | Home shelf carousel `.shelf-in` (`src/components/home/CatalogueShelf.tsx`) | Keep `<li>` as the list item and put the slide role on an inner element, or drop the list semantics (`role="list"` with `role="listitem"` children). |
| U27 | Medium | `link-in-text-block` (serious): the inline "Sign in" link is told apart from the sentence by colour only | `/register` ("Already registered? Sign in") and similar inline links | Underline inline links in running text (not only on hover). |
| U28 | Low | `region` (moderate), every storefront page: the top utility bar (`.bg-dark-strip`) sits outside any landmark | `src/components/layout/UtilityBar.tsx` | Wrap it in `<nav aria-label="Utility">` or move it inside `<header>`. |
| U29 | Low | `heading-order` (moderate): product cards use `h3` straight after the page `h1`, skipping `h2` | `/products`, `/publishers/[slug]` grids | Add a visually hidden `h2` ("Results") above the grid, or use `h2` in cards on those pages. |
| U30 | Low | `aria-allowed-role` (minor): `role="group"` on `<article>` and `<li>` carousel slides (hero and shelf) | `HeroSlider.tsx`, `CatalogueShelf.tsx` | Use `<div role="group" aria-roledescription="slide">`. |

axe rules marked "incomplete" (needing manual review) were colour contrast, which I measured by hand (U20), and
`aria-allowed-role` on 4 elements, which is covered by U30. Screen-reader testing (VoiceOver, NVDA) is still recommended before launch.

### SEO and sharing

| # | Sev | Finding | Recommendation |
|---|---|---|---|
| U21 | Low | No `<link rel="canonical">`. Filter and sort URLs (`?sort=`, `?page=`) create duplicate listings. | Add `alternates.canonical` per page. |
| U22 | Low | No OpenGraph or Twitter tags, so shared product links show no image or price. | Add `openGraph` in `generateMetadata` for products. |
| U23 | Low | No `Product` / `Offer` structured data (JSON-LD), which search engines use for price and availability rich results. | Add it once real prices exist. Serialise it safely (escape `<`) because it is injected as a script. |

### Admin console

| # | Sev | Finding | Recommendation |
|---|---|---|---|
| U24 | Low | Lists show "Loading…" text and load client-side after the shell. This is fine for staff, but there is no error state when an API call fails beyond the error boundary. | Add inline error and retry states to list components. |
| U25 | Low | The licence import page explains the CSV format only in small helper text, and there is no downloadable template. | Offer a sample CSV download. |

## Not reviewed

- Real checkout, payment and licence reveal UI. They are not built (commerce is off). U2–U4 and U9 must be designed into them.
- Email templates. There is no provider yet.
- Screen-reader testing with real assistive technology (VoiceOver, NVDA). The automated axe audit is done (U26–U30).
- Lighthouse performance scores. The specific performance issues found (U17, U18) are listed instead.
