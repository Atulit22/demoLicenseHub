"use client";

import Link from "next/link";
import { useState, type ChangeEvent } from "react";
import { adminCall } from "@/lib/admin/client";
import { PRODUCT_FIELDS, templateCsv, type ProductField } from "@/lib/admin/productImportFields";
import { Badge, Notice, tableClass, TableWrap, Td, Th, trClass } from "./ui";
import { Check, QuietButton, SaveMessage, useSaver } from "./FormKit";

interface Inspection {
  headers: string[];
  rowCount: number;
  sheetName?: string;
  mapping: Partial<Record<ProductField, string>>;
  ignored: string[];
  problems: string[];
}
interface ProblemRow {
  line: number;
  label: string;
  outcome: "invalid" | "duplicate_in_file" | "already_exists";
  errors: string[];
}
interface Preview {
  counts: { rows: number; ready: number; invalid: number; duplicateInFile: number; alreadyExists: number; priced: number };
  mapping: Partial<Record<ProductField, string>>;
  ignoredColumns: string[];
  problems: ProblemRow[];
  sample: { line: number; preview: { name: string; slug: string; publisher: string; category: string; subcategory: string | null; sku: string | null; price: string | null } }[];
}
interface Done {
  importId: string;
  rowCount: number;
  created: number;
  rejected: number;
}
type Loaded = { name: string; format: "csv" | "xlsx"; content?: string; contentBase64?: string };

const MAX_BYTES = 2 * 1024 * 1024;
const OUTCOME_TEXT: Record<ProblemRow["outcome"], string> = { invalid: "Invalid", duplicate_in_file: "Duplicate in file", already_exists: "Already exists" };
const NOT_MAPPED = "";

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Bulk product import: choose a CSV or XLSX file, check the column mapping, preview (nothing is stored), then confirm.
 * The file is read in the browser and sent to the server, which reads and validates it again on every step. Imported
 * products are drafts: nothing appears on the storefront until each one is priced, supplied, approved and activated.
 */
export function ProductImportForm({ canPrice }: { canPrice: boolean }) {
  const inspectSaver = useSaver();
  const previewSaver = useSaver();
  const commitSaver = useSaver();
  const [file, setFile] = useState<Loaded | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [mapping, setMapping] = useState<Partial<Record<ProductField, string>>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [accept, setAccept] = useState(false);
  const [done, setDone] = useState<Done | null>(null);

  const reset = () => {
    setInspection(null);
    setMapping({});
    setPreview(null);
    setAccept(false);
    setDone(null);
    inspectSaver.reset();
    previewSaver.reset();
    commitSaver.reset();
  };

  const body = (mode: "inspect" | "preview" | "commit", f: Loaded, m?: Partial<Record<ProductField, string>>) => ({
    mode, format: f.format, ...(f.format === "csv" ? { content: f.content } : { contentBase64: f.contentBase64 }), sourceName: f.name, ...(m ? { mapping: m } : {}), ...(mode === "commit" ? { acceptSkipped: accept } : {}),
  });

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    reset();
    setReadError(null);
    setFile(null);
    if (!f) return;
    const lower = f.name.toLowerCase();
    if (lower.endsWith(".xls")) return setReadError("This is an old .xls workbook. Open it in Excel and save it as .xlsx (or as CSV), then upload that.");
    if (lower.endsWith(".xlsm")) return setReadError("Macro-enabled workbooks are not accepted. Save a macro-free .xlsx.");
    const format = lower.endsWith(".xlsx") ? "xlsx" : lower.endsWith(".csv") || lower.endsWith(".txt") ? "csv" : null;
    if (!format) return setReadError("Choose a .csv or .xlsx file.");
    if (f.size === 0) return setReadError("The file is empty.");
    if (f.size > MAX_BYTES) return setReadError("The file is larger than 2 MB. Split it into smaller files.");
    const loaded: Loaded = format === "csv" ? { name: f.name, format, content: await f.text() } : { name: f.name, format, contentBase64: toBase64(await f.arrayBuffer()) };
    setFile(loaded);
    await inspectSaver.run(() => adminCall<Inspection>("/api/admin/product-imports", { method: "POST", body: body("inspect", loaded) }), {
      saved: "File read. Check the column mapping below.",
      refresh: false,
      onSaved: (i) => {
        setInspection(i);
        setMapping(i.mapping);
      },
    });
  }

  const missing = PRODUCT_FIELDS.filter((f) => f.required && !mapping[f.field]);
  const usedTwice = Object.values(mapping).filter((h, i, all) => h && all.indexOf(h) !== i);
  const mappingOk = inspection !== null && inspection.problems.length === 0 && missing.length === 0 && usedTwice.length === 0;

  function setField(field: ProductField, header: string) {
    setPreview(null);
    setAccept(false);
    setMapping((m) => {
      const next = { ...m };
      if (header === NOT_MAPPED) delete next[field];
      else next[field] = header;
      return next;
    });
  }

  async function runPreview() {
    if (!file) return;
    setAccept(false);
    await previewSaver.run(() => adminCall<Preview>("/api/admin/product-imports", { method: "POST", body: body("preview", file, mapping) }), { saved: "Checked. Nothing has been stored yet.", refresh: false, onSaved: setPreview });
  }

  async function runCommit() {
    if (!file) return;
    await commitSaver.run(() => adminCall<Done>("/api/admin/product-imports", { method: "POST", body: body("commit", file, mapping) }), {
      saved: "Import complete.",
      onSaved: (d) => {
        setDone(d);
        setPreview(null);
        setInspection(null);
        setFile(null);
        previewSaver.reset();
        inspectSaver.reset();
      },
    });
  }

  function downloadTemplate() {
    const url = URL.createObjectURL(new Blob([templateCsv()], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "licensehub-product-import-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  const skipped = preview ? preview.counts.rows - preview.counts.ready : 0;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <div>
          <label htmlFor="product-file" className="mb-1 block text-xs font-medium text-fg">Product file (CSV or XLSX)</label>
          <input id="product-file" type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => void onFile(e)} className="block w-full text-[13px] text-fg file:mr-3 file:h-9 file:rounded-store-sm file:border file:border-line-strong file:bg-surface file:px-3 file:text-[13px] file:font-medium hover:file:bg-surface-muted" />
          <p className="mt-1 text-[11px] text-fg-muted">The first row names the columns. Up to 1,000 products and 2 MB per file. For an Excel workbook only the first visible sheet is read.</p>
          {readError && <p role="alert" className="mt-1 text-[11px] font-medium text-danger">{readError}</p>}
        </div>
        <QuietButton onClick={downloadTemplate}>Download CSV template</QuietButton>
      </div>
      <SaveMessage state={inspectSaver.state} />

      {inspection && (
        <section aria-label="Column mapping" className="space-y-3 rounded-store border border-line p-4">
          <div>
            <h2 className="text-[13px] font-semibold text-fg">Column mapping</h2>
            <p className="text-xs text-fg-muted">{inspection.rowCount} product row{inspection.rowCount === 1 ? "" : "s"} found{inspection.sheetName ? ` in the sheet “${inspection.sheetName}”` : ""}. Each product field is read from the column you choose. Columns left unmapped are ignored: their contents are not imported and not stored.</p>
          </div>
          {inspection.problems.map((p) => <Notice key={p} tone="warning">{p}</Notice>)}
          <TableWrap label="Column mapping">
            <table className={tableClass}>
              <caption className="sr-only">Which column of the file feeds each product field</caption>
              <thead><tr><Th>Product field</Th><Th>Read from column</Th><Th>Notes</Th></tr></thead>
              <tbody>
                {PRODUCT_FIELDS.filter((f) => canPrice || !["sellingPrice", "listPrice", "currency", "taxInclusive"].includes(f.field)).map((f) => {
                  const chosen = mapping[f.field] ?? NOT_MAPPED;
                  const bad = (f.required && !chosen) || (chosen !== NOT_MAPPED && usedTwice.includes(chosen));
                  return (
                    <tr key={f.field} className={trClass}>
                      <Td className="whitespace-nowrap font-medium">{f.label}{f.required && <Badge tone="danger">Required</Badge>}</Td>
                      <Td>
                        <select aria-label={`Column for ${f.label}`} value={chosen} onChange={(e) => setField(f.field, e.target.value)} aria-invalid={bad || undefined} className={`h-8 max-w-64 rounded-store-sm border bg-surface px-2 text-[13px] ${bad ? "border-danger" : "border-line-strong"}`}>
                          <option value={NOT_MAPPED}>{f.required ? "Choose a column…" : "Not mapped"}</option>
                          {inspection.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                        </select>
                      </Td>
                      <Td className="text-fg-muted">{f.hint}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
          {(() => {
            const unused = inspection.headers.filter((h) => !Object.values(mapping).includes(h));
            return unused.length > 0 ? <p className="text-xs text-fg-muted"><strong className="text-fg">Ignored columns:</strong> {unused.join(", ")}</p> : null;
          })()}
          {!canPrice && <p className="text-xs text-fg-muted">Price columns are not offered because your role cannot set prices. Prices are set per product afterwards.</p>}
          {missing.length > 0 && <p role="alert" className="text-xs font-medium text-danger">Choose a column for: {missing.map((f) => f.label).join(", ")}.</p>}
          {usedTwice.length > 0 && <p role="alert" className="text-xs font-medium text-danger">The column “{usedTwice[0]}” is chosen for two fields. Each column can feed one field.</p>}
          <div className="flex flex-wrap items-center gap-3">
            <QuietButton onClick={() => void runPreview()} disabled={!mappingOk || previewSaver.busy} className="!border-transparent !bg-fg !text-bg">{previewSaver.busy ? "Checking…" : "Check file"}</QuietButton>
            <SaveMessage state={previewSaver.state} />
          </div>
        </section>
      )}

      {preview && (
        <section aria-label="Import preview" className="space-y-3 rounded-store border border-line p-4">
          <h2 className="text-[13px] font-semibold text-fg">Preview</h2>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[13px] sm:grid-cols-5">
            {([["Rows", preview.counts.rows], ["Ready", preview.counts.ready], ["Invalid", preview.counts.invalid], ["Duplicate in file", preview.counts.duplicateInFile], ["Already exist", preview.counts.alreadyExists]] as const).map(([label, n]) => (
              <div key={label}><dt className="text-[11px] font-medium uppercase tracking-wide text-fg-muted">{label}</dt><dd className="mt-0.5 text-lg font-semibold tabular-nums">{n}</dd></div>
            ))}
          </dl>
          {preview.problems.length > 0 && (
            <TableWrap label="Rows that will be skipped">
              <table className={tableClass}>
                <caption className="sr-only">Rows that cannot be imported, with the reason for each</caption>
                <thead><tr><Th>Line</Th><Th>Product</Th><Th>Result</Th><Th>Why</Th></tr></thead>
                <tbody>
                  {preview.problems.map((p) => (
                    <tr key={`${p.line}-${p.outcome}`} className={trClass}>
                      <Td mono>{p.line}</Td>
                      <Td>{p.label}</Td>
                      <Td><Badge tone={p.outcome === "invalid" ? "danger" : "warning"}>{OUTCOME_TEXT[p.outcome]}</Badge></Td>
                      <Td className="text-fg-muted">{p.errors.join(" ")}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          {skipped > preview.problems.length && <p className="text-xs text-fg-muted">The first {preview.problems.length} problem rows are listed.</p>}
          {preview.ignoredColumns.length > 0 && <p className="text-xs text-fg-muted"><strong className="text-fg">Left out:</strong> the columns {preview.ignoredColumns.join(", ")} are not imported.</p>}
          {preview.sample.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium text-fg">What will be created ({preview.counts.ready} product{preview.counts.ready === 1 ? "" : "s"}; the first {preview.sample.length} shown)</p>
              <TableWrap label="Products to be created">
                <table className={tableClass}>
                  <thead><tr><Th>Line</Th><Th>Name</Th><Th>Slug</Th><Th>Publisher</Th><Th>Category</Th><Th>SKU</Th><Th>Price</Th></tr></thead>
                  <tbody>
                    {preview.sample.map((s) => (
                      <tr key={s.line} className={trClass}>
                        <Td mono>{s.line}</Td><Td>{s.preview.name}</Td><Td mono>{s.preview.slug}</Td><Td>{s.preview.publisher}</Td><Td>{s.preview.category}{s.preview.subcategory ? ` / ${s.preview.subcategory}` : ""}</Td><Td mono>{s.preview.sku ?? "—"}</Td><Td>{s.preview.price ?? "—"}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </div>
          )}
          {preview.counts.ready === 0 ? (
            <Notice tone="warning">None of the rows can be imported.</Notice>
          ) : (
            <div className="space-y-3">
              <Notice tone="info">Every product is created as a <strong>draft</strong>. Nothing appears on the storefront until it has been priced, backed by an authorised supplier, stocked and approved. The import can be rolled back while every product is still an untouched draft.</Notice>
              {skipped > 0 && <Check label={`I understand that ${skipped} row${skipped === 1 ? "" : "s"} will be skipped and the other ${preview.counts.ready} imported.`} checked={accept} onChange={(e) => setAccept(e.target.checked)} />}
              <div className="flex flex-wrap items-center gap-3">
                <QuietButton onClick={() => void runCommit()} disabled={commitSaver.busy || (skipped > 0 && !accept)} className="!border-transparent !bg-action !font-semibold !text-on-action hover:!bg-action-hover">
                  {commitSaver.busy ? "Importing…" : `Import ${preview.counts.ready} product${preview.counts.ready === 1 ? "" : "s"}`}
                </QuietButton>
                <SubmitHint />
                <SaveMessage state={commitSaver.state} />
              </div>
            </div>
          )}
        </section>
      )}

      {done && (
        <Notice tone="success" title="Import complete">
          {done.rowCount} row{done.rowCount === 1 ? "" : "s"} processed: {done.created} product{done.created === 1 ? "" : "s"} created, {done.rejected} skipped.{" "}
          <Link href={`/admin/products/imports/${done.importId}`} prefetch={false} className="underline">View this import</Link> · <Link href="/admin/products?status=draft" prefetch={false} className="underline">View draft products</Link>
        </Notice>
      )}
    </div>
  );
}

function SubmitHint() {
  return <span className="text-xs text-fg-muted">All valid rows are created together, or none are.</span>;
}

