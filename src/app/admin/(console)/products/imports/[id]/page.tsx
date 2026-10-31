import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ProductImportRollback } from "@/components/admin/ProductImportRollback";
import { EmptyState, KV, NotStated, Notice, PageHead, Panel, StatusBadge, Td, TableSkeleton, TableWrap, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime } from "@/lib/admin/format";
import { PRODUCT_FIELDS } from "@/lib/admin/productImportFields";
import { can } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";
import { AuditHistory } from "../../../_lib/AuditHistory";
import { guard, idOf, type IdParams } from "../../../_lib/guard";

export const metadata = { title: "Product import" };

export default function ImportPage({ params }: { params: IdParams }) {
  return (
    <Suspense fallback={<TableSkeleton rows={6} label="Loading the import" />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: IdParams }) {
  const id = await idOf(params);
  return guard("catalogue:read", async (ctx) => {
    const data = await q.productImportDetail(ctx, id);
    if (!data) notFound();
    const { import: i, history } = data;
    const label = (field: string) => PRODUCT_FIELDS.find((f) => f.field === field)?.label ?? field;
    return (
      <>
        <PageHead back={{ href: "/admin/products/imports", label: "Import history" }} title={i.sourceName ?? "Product import"} description={<span className="flex items-center gap-1.5"><StatusBadge value={i.status} />{`${i.createdCount} product${i.createdCount === 1 ? "" : "s"} created by ${i.importedByEmail}`}</span>} />
        <div className="space-y-4">
          <Panel title="Summary">
            <KV
              columns={3}
              items={[
                { label: "Imported", value: formatDateTime(i.createdAt) },
                { label: "Imported by", value: i.importedByEmail },
                { label: "File", value: i.sourceName ?? <NotStated /> },
                { label: "Format", value: <span className="uppercase">{i.format}</span> },
                { label: "Rows in the file", value: i.rowCount },
                { label: "Products created", value: i.createdCount },
                { label: "Rows skipped", value: i.rejectedCount },
                { label: "Import id", value: <span className="font-mono text-xs">{i.id}</span> },
              ]}
            />
          </Panel>

          <Panel title="Columns used" description="Which column of the file fed each field. Only the mapping is kept, never the file's contents.">
            <dl className="grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-2 lg:grid-cols-3">
              {Object.entries(i.mapping).map(([field, header]) => (
                <div key={field} className="flex justify-between gap-3 border-b border-line py-1"><dt className="text-fg-muted">{label(field)}</dt><dd className="font-mono text-xs">{header}</dd></div>
              ))}
            </dl>
          </Panel>

          {i.status === "rolled_back" ? (
            <Notice tone="warning" title="This import was rolled back">
              Rolled back {i.rolledBackAt ? formatDateTime(i.rolledBackAt) : ""} by {i.rolledBackByEmail ?? "an administrator"}{i.rollbackReason ? `: ${i.rollbackReason}` : ""}. The products were deleted.
            </Notice>
          ) : (
            <Panel title="Products" flush description={i.productCount > i.products.length ? `${i.products.length} of ${i.productCount} shown.` : undefined} actions={can(ctx, "catalogue:delete") ? <ProductImportRollback id={i.id} count={i.productCount} /> : undefined}>
              {i.products.length === 0 ? (
                <EmptyState title="No products left from this import" />
              ) : (
                <TableWrap label="Products created by this import">
                  <table className={tableClass}>
                    <thead><tr><Th>Product</Th><Th>Slug</Th><Th>SKU</Th><Th>Publisher</Th><Th>Category</Th><Th>Status</Th></tr></thead>
                    <tbody>
                      {i.products.map((p) => (
                        <tr key={p.id} className={trClass}>
                          <Td><Link href={`/admin/products/${p.id}`} className="hover:underline">{p.name}</Link></Td>
                          <Td mono>{p.slug}</Td>
                          <Td mono>{p.sku ?? "—"}</Td>
                          <Td>{p.publisher}</Td>
                          <Td>{p.category}</Td>
                          <Td><StatusBadge value={p.status} /></Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </Panel>
          )}

          {history && history.length > 0 && <AuditHistory rows={history} />}
        </div>
      </>
    );
  });
}
