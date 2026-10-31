import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AvailabilityForm, PriceForm, ProductEditor } from "@/components/admin/ProductForms";
import { DuplicateProductButton } from "@/components/admin/ProductCreate";
import { DemotePanel, OwnStockPanel, PromotePanel } from "@/components/admin/ProductLifecycle";
import { AUTHORISATION_TEXT, Badge, EmptyState, KV, LinkCell, Mono, Notice, NotStated, PageHead, Panel, Readiness, StatusBadge, Td, TableSkeleton, TableWrap, tableClass, thClass, trClass } from "@/components/admin/ui";
import { formatDate, formatDateTime, formatMoney, humanize } from "@/lib/admin/format";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { guard, idOf, type IdParams } from "../../_lib/guard";
import { AuditHistory } from "../../_lib/AuditHistory";

export const metadata = { title: "Product" };

export default function ProductPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={10} label="Loading the product" />}>
      <Content params={params} />
    </Suspense>
  );
}

const safeHttp = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("catalogue:read", async (ctx) => {
    const data = await q.productDetail(ctx, id);
    if (!data) notFound();
    const { product: p, history } = data;
    const canWrite = can(ctx, "catalogue:write");
    const canPrice = can(ctx, "pricing:read");
    const canSupplier = can(ctx, "supplier:read");
    const canSetAvailable = p.origin === "commercial" && p.resaleAuthorised;
    const sourceUrl = safeHttp(p.sourceUrl);

    return (
      <>
        <PageHead
          back={{ href: "/admin/products", label: "Products" }}
          title={p.name + (p.variantLabel ? ` · ${p.variantLabel}` : "")}
          actions={canWrite ? <DuplicateProductButton id={p.id} /> : undefined}
          description={
            <span className="flex flex-wrap items-center gap-1.5">
              <StatusBadge value={p.origin} />
              <StatusBadge value={p.status} />
              <StatusBadge value={p.availability} />
              <Readiness value={p.readiness} />
              <Mono>{p.catalogueProductId}</Mono>
            </span>
          }
        />
        {p.origin === "reference" && can(ctx, "catalogue:approve") && (
          <div className="mb-4">
            <Panel title="Promote to commercial" description="The first step towards selling this product.">
              <PromotePanel id={p.id} slug={p.slug} />
            </Panel>
          </div>
        )}
        {p.origin === "commercial" && can(ctx, "supplier:map") && can(ctx, "supplier:write") && (
          <div className="mb-4 grid gap-4 lg:grid-cols-2">
            <Panel title="Own stock" description="Sell keys that LicenseHub holds itself.">
              <OwnStockPanel id={p.id} />
            </Panel>
            {can(ctx, "catalogue:approve") && (
              <Panel title="Return to reference" description="Undo the promotion, if nothing depends on it yet.">
                <DemotePanel id={p.id} slug={p.slug} />
              </Panel>
            )}
          </div>
        )}
        {p.origin === "reference" && (
          <div className="mb-4">
            <Notice tone="info" title="Reference product">
              This is publisher information, not a commercial offer. It has no LicenseHub price, no stock and no supplier authorisation, and it cannot be ordered. LicenseHub has not confirmed that it may resell it.
            </Notice>
          </div>
        )}

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-4">
            <Panel title="Identity and classification" id="identity">
              <KV
                columns={3}
                items={[
                  { label: "Slug", value: <Mono>{p.slug}</Mono> },
                  { label: "Catalogue ID", value: <Mono>{p.catalogueProductId}</Mono> },
                  { label: "SKU", value: p.sku ? <Mono>{p.sku}</Mono> : <NotStated /> },
                  { label: "Publisher", value: <LinkCell href={`/admin/publishers/${p.family.publisher.id}`}>{p.family.publisher.name}</LinkCell> },
                  { label: "Product family", value: <LinkCell href={`/admin/families/${p.family.id}`}>{p.family.catalogueFamilyId}</LinkCell> },
                  { label: "Variant", value: p.variantLabel ?? <NotStated /> },
                  { label: "Category", value: p.family.category.name },
                  { label: "Subcategory", value: p.family.subcategory?.name ?? <NotStated /> },
                  { label: "Platforms", value: p.platforms.length ? p.platforms.join(", ") : <NotStated /> },
                  { label: "Former addresses (aliases)", value: p.slugAliases.length ? p.slugAliases.map((a) => <Mono key={a}>{a} </Mono>) : "None", wide: true },
                ]}
              />
              <p className="mt-3 text-xs text-fg-muted">Category, subcategory and publisher belong to the product family: change them on the <Link href={`/admin/families/${p.family.id}`} className="text-primary hover:underline">family page</Link>.</p>
            </Panel>

            <Panel title="Edit product" id="edit" description={canWrite ? "Unknown values stay empty. Slug, origin, prices and availability are managed in their own sections." : "You can view this product but not edit it."}>
              <ProductEditor
                productId={p.id}
                origin={p.origin}
                readOnly={!canWrite}
                canApprove={can(ctx, "catalogue:approve")}
                initial={{ name: p.name, variantLabel: p.variantLabel, sku: p.sku, shortDescription: p.shortDescription, description: p.description, features: p.features, platforms: p.platforms, licenceType: p.licenceType, termMonths: p.termMonths, devices: p.devices, devicesUnlimited: p.devicesUnlimited, users: p.users, region: p.region, taxClass: p.taxClass, bestSeller: p.bestSeller, lowStockThreshold: p.lowStockThreshold, status: p.status }}
              />
            </Panel>

            {canPrice && (
              <Panel title="Pricing" id="pricing" description="Three different things, kept apart: the publisher’s reference price (information), LicenseHub’s selling price (what a customer pays) and the supplier’s cost (what LicenseHub pays; see supplier mappings).">
                <PriceForm
                  productId={p.id}
                  origin={p.origin}
                  readOnly={!can(ctx, "pricing:write")}
                  prices={p.prices.map((x) => ({ currency: x.currency, referencePriceCents: x.referencePriceCents, sellingPriceCents: x.sellingPriceCents, listPriceCents: x.listPriceCents, taxInclusive: x.taxInclusive }))}
                />
                {!can(ctx, "pricing:write") && <p className="mt-3 text-xs text-fg-muted">Prices move money, so changing them needs the pricing permission.</p>}
              </Panel>
            )}

            <Panel title="Availability" id="availability">
              <AvailabilityForm productId={p.id} current={p.availability} canSetAvailable={canSetAvailable} readOnly={!canWrite} />
            </Panel>

            <Panel title="Media" id="media" description="Image references and the rights record for each. A web address alone never makes an image usable.">
              {p.images.length === 0 ? (
                <p className="text-[13px] text-fg-muted">No images are recorded for this product.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {p.images.map((img, i) => (
                    <li key={`${img.sourceUrl ?? img.localPath ?? "image"}-${i}`} className="flex flex-wrap items-start gap-4 py-3 first:pt-0 last:pb-0">
                      {img.rights === "authorized" && img.localPath ? (
                        // eslint-disable-next-line @next/next/no-img-element -- a small admin preview of an already-hosted, rights-cleared file
                        <img src={img.localPath} alt={img.alt ?? ""} className="h-16 w-24 rounded-store-sm border border-line bg-surface-muted object-contain" />
                      ) : (
                        <div className="grid h-16 w-24 place-items-center rounded-store-sm border border-dashed border-line-strong text-[11px] text-fg-muted">Not shown</div>
                      )}
                      <div className="min-w-0 flex-1 text-[13px]">
                        <p className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={img.rights === "authorized" ? "success" : "warning"}>{img.rights === "authorized" ? "Rights: authorized" : "Rights: unverified"}</Badge>
                          {img.role && <Badge>{humanize(img.role)}</Badge>}
                        </p>
                        <p className="mt-1 text-fg-muted">Rights record: {img.rightsRef ?? "none"}</p>
                        {img.sourceUrl && <p className="mt-0.5 break-all text-xs text-fg-subtle">Source: {img.sourceUrl}</p>}
                        {img.rights !== "authorized" && <p className="mt-1 text-xs text-warning">Not displayed anywhere until a rights record exists.</p>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>

          <div className="space-y-4">
            <Panel title="Commercial state" id="commercial">
              <KV
                columns={1}
                items={[
                  { label: "Origin", value: <StatusBadge value={p.origin} /> },
                  { label: "Orderability (if commerce were on)", value: <Readiness value={p.readiness} /> },
                  { label: "Resale authorised", value: <Badge tone={p.resaleAuthorised ? "success" : "neutral"}>{p.resaleAuthorised ? "Yes" : "No"}</Badge> },
                  { label: "Tax class", value: humanize(p.taxClass) },
                  { label: "Tracked stock", value: p.stockQuantity ?? <NotStated /> },
                  { label: "Licence keys held", value: Object.keys(p.licenceStock).length ? Object.entries(p.licenceStock).map(([s, n]) => `${n} ${s}`).join(", ") : "None" },
                ]}
              />
            </Panel>

            {canSupplier && (
              <Panel title="Supplier mappings" flush id="mappings">
                {p.mappings.length === 0 ? (
                  <EmptyState title="Not mapped to any supplier">Without a mapped, active supplier that has a confirmed agreement, this product is not authorised for resale.</EmptyState>
                ) : (
                  <TableWrap label="Supplier mappings of this product">
                    <table className={tableClass}>
                      <thead>
                        <tr><th scope="col" className={thClass}>Supplier</th><th scope="col" className={thClass}>Status</th></tr>
                      </thead>
                      <tbody>
                        {p.mappings.map((m) => (
                          <tr key={m.id} className={trClass}>
                            <Td>
                              <LinkCell href={`/admin/supplier-mappings/${m.id}`}>{m.supplier.name}</LinkCell>
                              <div><Mono>{m.supplierSku}</Mono></div>
                            </Td>
                            <Td>
                              <StatusBadge value={m.mappingStatus} />
                              <div className="mt-1 text-[11px] text-fg-muted">{!m.supplier.active ? AUTHORISATION_TEXT.supplier_inactive : !m.supplier.agreementConfirmed ? AUTHORISATION_TEXT.agreement_missing : m.mappingStatus === "mapped" ? AUTHORISATION_TEXT.authorised : ""}</div>
                            </Td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </Panel>
            )}

            <Panel title="Provenance" id="provenance" description="Where this record came from. Internal; never shown to customers.">
              <KV
                columns={1}
                items={[
                  { label: "Source", value: p.sourceName ?? <NotStated /> },
                  { label: "Source address", value: sourceUrl ? <a href={sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-primary hover:underline">{sourceUrl}</a> : p.sourceUrl ? <span className="break-all">{p.sourceUrl}</span> : <NotStated /> },
                  { label: "Imported", value: p.sourceImportedAt ? formatDateTime(p.sourceImportedAt) : <NotStated /> },
                  { label: "Approval", value: p.origin === "commercial" ? "Commercial record" : "Reference only: not approved for sale" },
                  { label: "Created", value: formatDate(p.createdAt) },
                  { label: "Last updated", value: formatDateTime(p.updatedAt) },
                ]}
              />
            </Panel>

            {p.prices.length > 0 && canPrice && (
              <Panel title="Price summary" id="price-summary">
                <ul className="space-y-1.5 text-[13px]">
                  {p.prices.map((x) => (
                    <li key={x.currency} className="flex justify-between gap-3">
                      <span className="font-mono text-xs text-fg-muted">{x.currency}</span>
                      <span className="tabular-nums">{x.sellingPriceCents !== null ? `${formatMoney(x.sellingPriceCents, x.currency)} selling` : x.referencePriceCents !== null ? `${formatMoney(x.referencePriceCents, x.currency)} publisher ref.` : "—"}</span>
                    </li>
                  ))}
                </ul>
              </Panel>
            )}
          </div>
        </div>

        {history.length > 0 && <AuditHistory rows={history} />}
      </>
    );
  });
}

