import { Check } from "lucide-react";
import { AddToBasketButton } from "@/components/basket/AddToBasketButton";
import { CompareButton } from "@/components/compare/CompareButton";
import { WishlistButton } from "@/components/wishlist/WishlistButton";
import { LICENCE_TYPE_LABEL, describeTerm, describeUsage, formatPrice, stockLevel } from "@/lib/catalogue";
import { cx } from "@/lib/cx";
import { site } from "@/lib/site";
import type { ProductDetail } from "@/types/catalogue";
import { ProductVisual } from "./ProductVisual";

const REGION_NAME: Record<string, string> = {
  EU: "European Union",
  DACH: "Germany, Austria, Switzerland",
  UK: "United Kingdom",
  US: "United States",
  APAC: "Asia-Pacific",
  WW: "Worldwide",
};
const STOCK_TEXT = { "in-stock": "In stock", low: "Low stock", out: "Out of stock" } as const;
const STOCK_TONE = { "in-stock": "text-success", low: "text-warning", out: "text-danger" } as const;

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

/** Presentation only: receives a fully-formed ProductDetail. */
export function ProductDetails({ product }: { product: ProductDetail }) {
  const level = stockLevel(product.stock);
  return (
    <div className="space-y-12">
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-12">
        <ProductVisual category={product.category.slug} className="aspect-[16/10] rounded-store border border-line" />

        <div className="space-y-5">
          <div>
            <p className="text-xs font-medium text-fg-subtle">Sample product · {product.publisher.name}</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">{product.name}</h1>
          </div>

          <dl className="rounded-store border border-line bg-surface px-4">
            <Row label="Licence type" value={LICENCE_TYPE_LABEL[product.licenceType]} />
            <Row label="Region" value={`${product.region} · ${REGION_NAME[product.region]}`} />
            <Row label="Term" value={describeTerm(product.termMonths)} />
            <Row label="Includes" value={describeUsage(product.devices, product.users)} />
          </dl>

          <div className="rounded-store border border-line bg-surface p-4">
            <div className="flex items-end justify-between gap-4">
              <div>
                <p className="text-xs text-fg-subtle">{site.priceLabel}</p>
                <p className="tabular-nums">
                  <span className="text-3xl font-semibold tracking-tight text-action-ink">{formatPrice(product.priceCents)}</span>{" "}
                  <span className="text-sm text-fg-subtle">excl. VAT</span>
                </p>
              </div>
              <p className="text-right text-xs">
                <span className="block text-fg-subtle">{site.availabilityNote}</span>
                <span className={cx("inline-flex items-center gap-1.5 text-sm font-medium", STOCK_TONE[level])}>
                  <span className="size-1.5 rounded-full bg-current" aria-hidden />
                  {STOCK_TEXT[level]}
                </span>
              </p>
            </div>
            <AddToBasketButton productId={product.slug} name={product.name} inStock={product.stock > 0} className="mt-4" />
            <div className="mb-3 grid gap-2 sm:grid-cols-2">
              <WishlistButton productId={product.slug} name={product.name} variant="full" />
              <CompareButton productId={product.slug} name={product.name} variant="full" />
            </div>
            <p className="text-xs text-fg-subtle">Demo basket: nothing is charged and no real order is placed.</p>
          </div>
        </div>
      </div>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-12">
        <div className="space-y-10">
          <section>
            <h2 className="mb-3 text-lg font-semibold tracking-tight">Description</h2>
            <p className="text-sm text-fg-muted">{product.description}</p>
          </section>
          <List title="Key features" items={product.features} check />
          <List title="What’s included" items={product.included} />
        </div>
        <div className="space-y-10">
          <List title="System requirements" items={product.requirements} />
          <section>
            <h2 className="mb-1 text-lg font-semibold tracking-tight">Licence information</h2>
            <dl>
              <Row label="Devices" value={product.devices === "unlimited" ? "Unlimited" : String(product.devices)} />
              <Row label="Users" value={String(product.users)} />
              <Row label="Licence key" value="Not issued in this demo" />
              <Row label="VAT" value="Prices excl. VAT; not calculated in this demo" />
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}
