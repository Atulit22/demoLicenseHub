import Link from "next/link";
import { Check } from "lucide-react";
import { AVAILABILITY_TEXT, AVAILABILITY_TONE, KIND_LABEL, LICENCE_TYPE_LABEL, effectiveAvailability, isOrderable, REGION_NAME, describeTerm, describeUsage, discountPercent, formatPrice } from "@/lib/format";
import { cx } from "@/lib/cx";
import { site } from "@/lib/site";
import type { ProductDetail, ProductView, VariantSummary } from "@/types/catalogue";
import { BuyBox } from "./BuyBox";
import { ProductGallery } from "./ProductGallery";
import { ProductGrid } from "./ProductGrid";
import { VariantPicker } from "./VariantPicker";

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 border-b border-line py-2.5 text-sm last:border-b-0">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}

function List({ title, items, check }: { title: string; items: string[]; check?: boolean }) {
  if (items.length === 0) return null;
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold tracking-tight">{title}</h2>
      <ul className="space-y-2 text-sm">
        {items.map((item) => (
          <li key={item} className="flex gap-2.5 text-fg-muted">
            {check ? <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <span className="mt-2 size-1 shrink-0 rounded-full bg-fg-subtle" aria-hidden />}
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Related({ title, products }: { title: string; products: ProductView[] }) {
  if (products.length === 0) return null;
  return (
    <section>
      <h2 className="mb-4 text-lg font-semibold tracking-tight">{title}</h2>
      <ProductGrid products={products} />
    </section>
  );
}

const MIN_COMPUTED = 2; // similar / same-publisher suggestions need at least this many to be worth a section

/** Licence rows for values the catalogue actually has. Unknown values are left out, never defaulted. */
function licenceRows(p: ProductDetail): [string, string][] {
  const rows: [string, string | null][] = [
    ["Edition", p.edition],
    ["Product type", p.kind === "licence" ? null : KIND_LABEL[p.kind]],
    ["Licence type", p.licenceType ? LICENCE_TYPE_LABEL[p.licenceType] : null],
    ["Duration", p.termMonths !== null || p.licenceType === "perpetual" || p.licenceType === "second-hand" ? describeTerm(p.termMonths, p.licenceType) : null],
    ["Region", p.region ? `${p.region} · ${REGION_NAME[p.region]}` : p.regionNote],
    ["Devices", p.devices === null ? null : p.devices === "unlimited" ? "Unlimited" : String(p.devices)],
    ["Users", p.users === null ? null : String(p.users)],
    ["Platform", p.platforms.length ? p.platforms.join(", ") : null],
    ["Architecture", p.architecture],
  ];
  return rows.filter((r): r is [string, string] => r[1] !== null);
}

/** Presentation only: receives a fully-formed ProductDetail. */
export function ProductDetails({ product }: { product: ProductDetail }) {
  const status = effectiveAvailability(product);
  const reference = !isOrderable(product);
  const discount = discountPercent(product.priceCents, product.listPriceCents);
  const rows = licenceRows(product);
  const glance = [
    product.licenceType ? LICENCE_TYPE_LABEL[product.licenceType] : null,
    product.region ? REGION_NAME[product.region] : null,
    ...product.platforms.slice(0, 2),
  ].filter((x): x is string => Boolean(x)).concat(
    product.termMonths !== null || product.licenceType === "perpetual" || product.licenceType === "second-hand" ? [describeTerm(product.termMonths, product.licenceType)] : [],
  );
  const usage = product.devices !== null || product.users !== null ? describeUsage(product.devices, product.users) : null;
  const self: VariantSummary = {
    id: product.id, slug: product.slug, sku: product.sku, name: product.name, variantLabel: product.variantLabel,
    licenceType: product.licenceType, termMonths: product.termMonths, devices: product.devices, users: product.users,
    region: product.region, platforms: product.platforms, priceCents: product.priceCents, listPriceCents: product.listPriceCents, availability: status,
  };
  const rel = product.relations;
  const related = [...rel.related, ...rel.recommended.filter((r) => !rel.related.some((x) => x.id === r.id))];
  const { similar, samePublisher } = product.suggestions;
  const productInfo: [string, string][] = [
    ...(product.sku ? ([["SKU", product.sku]] as [string, string][]) : []),
    ...(product.availability.delivery ? ([["Delivery", product.availability.delivery]] as [string, string][]) : []),
  ];

  return (
    <div className="space-y-12">
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-12">
        <ProductGallery key={product.id} images={product.gallery} category={product.category.slug} name={product.name} />

        <div className="space-y-5">
          <div>
            <p className="text-sm">
              <Link href={`/products?publisher=${product.publisher.slug}`} className="font-medium text-primary hover:underline">
                {product.publisher.name}
              </Link>
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">{product.name}</h1>
            {(product.kind !== "licence" || product.edition || reference) && (
              <p className="mt-2 flex flex-wrap gap-2 text-xs font-medium">
                {product.edition && <span className="rounded-store-sm bg-surface-muted px-2 py-0.5">{product.edition} edition</span>}
                {product.kind !== "licence" && <span className="rounded-store-sm bg-surface-muted px-2 py-0.5">{KIND_LABEL[product.kind]}</span>}
                {reference && <span className="rounded-store-sm border border-line px-2 py-0.5 text-fg-muted">Reference product</span>}
              </p>
            )}
          </div>

          {product.shortDescription && <p className="text-sm text-fg-muted">{product.shortDescription}</p>}

          {(glance.length > 0 || usage) && (
            <ul className="flex flex-wrap gap-2 text-xs" aria-label="Licence summary">
              {[...glance, ...(usage ? [usage] : [])].map((g) => (
                <li key={g} className="rounded-store-sm border border-line bg-surface-muted px-2 py-1 font-medium">
                  {g}
                </li>
              ))}
            </ul>
          )}

          <VariantPicker current={self} family={[self, ...product.variants]} />

          <div className="rounded-store border border-line bg-surface p-4">
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums">
              <span className={product.priceCents === null ? "text-xl font-semibold tracking-tight text-fg-muted" : "font-mono text-3xl font-semibold tracking-tight text-action-ink"}>{formatPrice(product.priceCents)}</span>
              {product.priceCents !== null && <span className="text-sm text-fg-subtle">{site.priceNote}</span>}
              {product.listPriceCents && discount > 0 && (
                <>
                  <s className="font-mono text-sm text-fg-subtle" aria-label={`Previous price ${formatPrice(product.listPriceCents)}`}>
                    {formatPrice(product.listPriceCents)}
                  </s>
                  <span className="rounded-store-sm bg-action-soft px-1.5 py-0.5 text-xs font-semibold text-action-ink">−{discount}%</span>
                </>
              )}
            </p>
            {product.priceCents !== null && <p className="mt-1 text-xs text-fg-subtle">{site.vatNote}</p>}
            {product.priceCents !== null && product.priceBasis === "publisher-reference" && (
              <p className="mt-1 text-xs text-fg-muted">Publisher reference price, not a LicenseHub offer.</p>
            )}
            {reference && <p className="mt-3 rounded-store-sm border border-line bg-surface-muted px-3 py-2 text-xs text-fg-muted">{site.referenceNotice}</p>}

            <p className={cx("mt-3 inline-flex items-center gap-1.5 text-sm font-medium", AVAILABILITY_TONE[status])}>
              <span className="size-1.5 rounded-full bg-current" aria-hidden />
              {AVAILABILITY_TEXT[status]}
            </p>

            <div className="mt-4">
              <BuyBox key={product.id} productId={product.id} name={product.name} availability={status} />
            </div>
            {product.sku && <p className="mt-2 text-xs text-fg-subtle">SKU {product.sku}</p>}
          </div>
        </div>
      </div>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-12">
        <div className="space-y-10">
          {product.description && (
            <section>
              <h2 className="mb-3 text-lg font-semibold tracking-tight">Description</h2>
              <p className="whitespace-pre-line text-sm text-fg-muted">{product.description}</p>
            </section>
          )}
          <List title="Key features" items={product.features} check />
          <List title="What’s included" items={product.included} />
          {product.activation && (
            <section>
              <h2 className="mb-3 text-lg font-semibold tracking-tight">Activation</h2>
              <p className="whitespace-pre-line text-sm text-fg-muted">{product.activation}</p>
            </section>
          )}
        </div>
        <div className="space-y-10">
          <List title="System requirements" items={product.requirements} />
          {rows.length > 0 && (
            <section>
              <h2 className="mb-1 text-lg font-semibold tracking-tight">Licence information</h2>
              <dl>
                {rows.map(([k, v]) => (
                  <Row key={k} label={k} value={v} />
                ))}
              </dl>
            </section>
          )}
          {productInfo.length > 0 && (
            <section>
              <h2 className="mb-1 text-lg font-semibold tracking-tight">Product information</h2>
              <dl>
                {productInfo.map(([k, v]) => (
                  <Row key={k} label={k} value={v} />
                ))}
              </dl>
            </section>
          )}
        </div>
      </div>

      <div className="space-y-10">
        <Related title="Bundles including this product" products={rel.bundles} />
        <Related title="Upgrade options" products={rel.upgrades} />
        <Related title={product.kind === "bundle" ? "Included and related products" : "Related products"} products={related} />
        {related.length === 0 && similar.length >= MIN_COMPUTED && <Related title="Similar products" products={similar} />}
        {samePublisher.length >= MIN_COMPUTED && <Related title={`More from ${product.publisher.name}`} products={samePublisher} />}
      </div>
    </div>
  );
}
