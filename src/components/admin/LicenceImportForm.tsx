"use client";

import Link from "next/link";
import { useState, type ChangeEvent } from "react";
import { adminCall } from "@/lib/admin/client";
import { parseMoneyInput } from "@/lib/admin/format";
import { Badge, Notice, tableClass, TableWrap, Td, Th, trClass } from "./ui";
import { Check, QuietButton, SaveMessage, SelectInput, SubmitButton, TextInput, useSaver } from "./FormKit";
import { STORE_CURRENCY } from "@/lib/currency";

interface Row {
  line: number;
  product: string;
  productName: string | null;
  maskedKey: string;
  region: string | null;
  outcome: "ready" | "duplicate_in_file" | "already_stocked" | "invalid";
  reason: string | null;
}
interface Preview {
  counts: { processed: number; ready: number; duplicateInFile: number; alreadyStocked: number; invalid: number };
  rows: Row[];
  readySample: Row[];
}
interface Done {
  processed: number;
  imported: number;
  duplicates: number;
  invalid: number;
  batchId: string;
}

const OUTCOME_TEXT: Record<Row["outcome"], string> = { ready: "Ready", duplicate_in_file: "Duplicate in file", already_stocked: "Already stocked", invalid: "Invalid" };
const MAX_TEXT_FILE = 1_000_000;
const MAX_XLSX_FILE = 2 * 1024 * 1024;

export interface ProductChoice {
  slug: string;
  label: string;
}

type PickedFile = { name: string; format: "csv" | "txt" | "xlsx"; content: string; contentBase64?: string };

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Bulk key import: choose a file, preview (nothing is stored), then confirm. The file is read in the browser and sent
 * to the server, which parses and checks it again on both steps; the keys are encrypted there and never come back, so
 * the tables below show only the last four characters.
 */
export function LicenceImportForm({ products }: { products: ProductChoice[] }) {
  const preview = useSaver();
  const commit = useSaver();
  const [file, setFile] = useState<PickedFile | null>(null);
  const [product, setProduct] = useState("");
  const [purchaseReference, setPurchaseReference] = useState("");
  const [cost, setCost] = useState("");
  const [currency, setCurrency] = useState<string>(STORE_CURRENCY);
  const costCents = cost.trim() === "" ? null : parseMoneyInput(cost);
  const costError = cost.trim() !== "" && costCents === null ? "Enter an amount such as 12.50." : undefined;
  const [result, setResult] = useState<Preview | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [accept, setAccept] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    setResult(null);
    setDone(null);
    setAccept(false);
    setReadError(null);
    if (!f) return setFile(null);
    // Convenience only: the server checks the type, size and content again on every request.
    const format = /\.xlsx$/i.test(f.name) ? "xlsx" : /\.txt$/i.test(f.name) ? "txt" : /\.csv$/i.test(f.name) ? "csv" : null;
    if (!format) {
      setFile(null);
      setReadError("Choose a .csv, .txt or .xlsx file.");
      return;
    }
    if (f.size > (format === "xlsx" ? MAX_XLSX_FILE : MAX_TEXT_FILE)) {
      setFile(null);
      setReadError(format === "xlsx" ? "The workbook is larger than 2 MB. Split it into smaller files." : "The file is larger than 1 MB. Split it into smaller files.");
      return;
    }
    if (format === "xlsx") setFile({ name: f.name, format, content: "", contentBase64: toBase64(new Uint8Array(await f.arrayBuffer())) });
    else setFile({ name: f.name, format, content: await f.text() });
  }

  function cancel() {
    setResult(null);
    setAccept(false);
    setFile(null);
    preview.reset();
    const input = document.getElementById("import-file") as HTMLInputElement | null;
    if (input) input.value = "";
  }

  const body = (mode: "preview" | "commit") => file && { mode, format: file.format, ...(file.format === "xlsx" ? { contentBase64: file.contentBase64 } : { content: file.content }), ...(product.trim() ? { product: product.trim() } : {}), sourceName: file.name, ...(purchaseReference.trim() ? { purchaseReference: purchaseReference.trim() } : {}), ...(costCents !== null ? { acquisitionCostCents: costCents, currency: currency.trim().toUpperCase() } : {}), ...(mode === "commit" ? { acceptSkipped: accept } : {}) };

  async function runPreview() {
    setDone(null);
    setAccept(false);
    await preview.run(() => adminCall<Preview>("/api/admin/licences/import", { method: "POST", body: body("preview") }), { saved: "Checked. Nothing has been stored yet.", refresh: false, onSaved: setResult });
  }

  async function runCommit() {
    await commit.run(() => adminCall<Done>("/api/admin/licences/import", { method: "POST", body: body("commit") }), {
      saved: "Import complete.",
      onSaved: (d) => {
        setDone(d);
        setResult(null);
        setFile(null);
        preview.reset(); // "Checked. Nothing has been stored yet." would now be untrue
      },
    });
  }

  const skipped = result ? result.counts.processed - result.counts.ready : 0;

  return (
    <div className="space-y-4">
      <form onSubmit={(e) => { e.preventDefault(); void runPreview(); }} className="space-y-3" noValidate>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="import-file" className="mb-1 block text-xs font-medium text-fg">Key file</label>
            <input id="import-file" type="file" accept=".csv,.txt,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={onFile} className="block w-full text-[13px] text-fg file:mr-3 file:h-9 file:rounded-store-sm file:border file:border-line-strong file:bg-surface file:px-3 file:text-[13px] file:font-medium" />
            <p className="mt-1 text-[11px] text-fg-muted">CSV or XLSX (first sheet) with a header row: product, license_key, region (optional). Or a TXT file with one key per line. Up to 5,000 rows; 1 MB for text, 2 MB for a workbook.</p>
            {readError && <p role="alert" className="mt-1 text-[11px] font-medium text-danger">{readError}</p>}
          </div>
          <SelectInput label="Product" value={product} onChange={(e) => setProduct(e.target.value)} options={[{ value: "", label: "Select a product…" }, ...products.map((p) => ({ value: p.slug, label: p.label }))]} hint="Required for a TXT file. For a CSV or XLSX it only fills rows that have no product column." />
        </div>
        <fieldset className="grid gap-3 rounded-store border border-line p-3 sm:grid-cols-3">
          <legend className="px-1 text-xs font-medium text-fg">Where these keys came from (recorded with the import)</legend>
          <TextInput label="Purchase reference" value={purchaseReference} onChange={(e) => setPurchaseReference(e.target.value)} maxLength={100} hint="The supplier's invoice or order number." />
          <TextInput label="Cost per key" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} maxLength={12} error={costError} hint="Optional. What you paid for one key." />
          <TextInput label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} maxLength={3} hint="Used with the cost." />
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={preview.busy} disabled={!file || Boolean(costError)}>Check file</SubmitButton>
          {file && <span className="text-xs text-fg-muted">{file.name}</span>}
        </div>
        <SaveMessage state={preview.state} />
      </form>

      {result && (
        <section aria-label="Import preview" className="space-y-3 rounded-store border border-line p-4">
          <h2 className="text-[13px] font-semibold text-fg">Preview</h2>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[13px] sm:grid-cols-5">
            {([["Total", result.counts.processed], ["Valid", result.counts.ready], ["Duplicate in file", result.counts.duplicateInFile], ["Already stocked", result.counts.alreadyStocked], ["Invalid", result.counts.invalid]] as const).map(([label, n]) => (
              <div key={label}><dt className="text-[11px] font-medium uppercase tracking-wide text-fg-muted">{label}</dt><dd className="mt-0.5 text-lg font-semibold tabular-nums">{n}</dd></div>
            ))}
          </dl>
          {result.rows.length > 0 && (
            <TableWrap label="Rows that will be skipped">
              <table className={tableClass}>
                <caption className="sr-only">Rows that cannot be imported</caption>
                <thead><tr><Th>Line</Th><Th>Product</Th><Th>Key</Th><Th>Result</Th><Th>Reason</Th></tr></thead>
                <tbody>
                  {result.rows.map((r) => (
                    <tr key={`${r.line}-${r.outcome}`} className={trClass}>
                      <Td mono>{r.line}</Td>
                      <Td>{r.productName ?? (r.product || "—")}</Td>
                      <Td mono>{r.maskedKey || "—"}</Td>
                      <Td><Badge tone={r.outcome === "invalid" ? "danger" : "warning"}>{OUTCOME_TEXT[r.outcome]}</Badge></Td>
                      <Td className="text-fg-muted">{r.reason}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          {skipped > result.rows.length && <p className="text-xs text-fg-muted">The first {result.rows.length} problem rows are listed.</p>}
          {result.counts.ready === 0 ? (
            <Notice tone="warning">None of the rows can be imported.</Notice>
          ) : (
            <div className="space-y-3">
              {skipped > 0 && <Check label={`I understand that ${skipped} row${skipped === 1 ? "" : "s"} will be skipped and the other ${result.counts.ready} imported.`} checked={accept} onChange={(e) => setAccept(e.target.checked)} />}
              <div className="flex flex-wrap items-center gap-3">
                <QuietButton onClick={cancel} disabled={commit.busy}>Cancel</QuietButton>
                <QuietButton onClick={() => void runCommit()} disabled={commit.busy || (skipped > 0 && !accept)} className="!border-transparent !bg-action !font-semibold !text-on-action hover:!bg-action-hover">
                  {commit.busy ? "Importing…" : `Import ${result.counts.ready} key${result.counts.ready === 1 ? "" : "s"}`}
                </QuietButton>
                <SaveMessage state={commit.state} />
              </div>
            </div>
          )}
        </section>
      )}

      {done && (
        <Notice tone="success" title="Import complete">
          {done.processed} rows processed. {done.imported} imported, {done.duplicates} duplicate{done.duplicates === 1 ? "" : "s"}, {done.invalid} invalid. <Link href={`/admin/licences/batches/${done.batchId}`} prefetch={false} className="underline">View this import</Link> · <Link href="/admin/licences" prefetch={false} className="underline">View inventory</Link>
        </Notice>
      )}
    </div>
  );
}
