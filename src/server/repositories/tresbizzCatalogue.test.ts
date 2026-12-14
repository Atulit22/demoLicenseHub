// The Tresbizz catalogue file against the client's PDF. EXPECTED below is typed in by hand from pages 3 and 4 of
// "Tresbizz Technologies - Company Profile & Product Directory (2).pdf" (whole currency units: AED list price, USD equivalent), independently of the
// data file, so a typo in either place fails here.

import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateTax } from "../commerce/tax";
import { loadTresbizzCatalogue, validateTresbizzCatalogue, type TresbizzCatalogue } from "./tresbizzCatalogue";

const EXPECTED: Record<string, { name: string; label: string; aed: number | null; usd: number | null; stock: "in_stock" | "out_of_stock" }> = {
  "tz-windows-10-professional-digital": { name: "Windows 10 Professional", label: "Digital License", aed: 150, usd: 41, stock: "in_stock" },
  "tz-windows-10-professional-media-pack": { name: "Windows 10 Professional", label: "Media Pack", aed: null, usd: null, stock: "out_of_stock" },
  "tz-windows-11-professional-digital": { name: "Windows 11 Professional", label: "Digital License", aed: 175, usd: 48, stock: "in_stock" },
  "tz-windows-11-professional-media-pack": { name: "Windows 11 Professional", label: "Media Pack", aed: 225, usd: 61, stock: "in_stock" },
  "tz-sql-server-standard-2014": { name: "SQL Server Standard 2014", label: "Digital License", aed: 1530, usd: 417, stock: "in_stock" },
  "tz-sql-server-standard-2017": { name: "SQL Server Standard 2017", label: "Digital License", aed: 1780, usd: 485, stock: "in_stock" },
  "tz-sql-server-standard-2019": { name: "SQL Server Standard 2019", label: "Digital License", aed: 2155, usd: 587, stock: "in_stock" },
  "tz-sql-server-standard-2022": { name: "SQL Server Standard 2022", label: "Digital License", aed: 3975, usd: 1083, stock: "in_stock" },
  "tz-windows-server-2022-standard": { name: "Windows Server 2022 Standard", label: "Digital License", aed: 1775, usd: 484, stock: "in_stock" },
  "tz-windows-server-2026-standard": { name: "Windows Server 2026 Standard", label: "Digital License", aed: 2150, usd: 586, stock: "in_stock" },
  "tz-office-professional-plus-2021": { name: "Office Professional Plus 2021", label: "Digital License", aed: 350, usd: 95, stock: "in_stock" },
  "tz-project-standard-2024": { name: "Project Standard 2024", label: "Digital License", aed: 1390, usd: 379, stock: "in_stock" },
  "tz-visio-professional-2019": { name: "Visio Professional 2019", label: "Digital License", aed: 850, usd: 232, stock: "in_stock" },
  "tz-visio-professional-2021": { name: "Visio Professional 2021", label: "Digital License", aed: 1150, usd: 313, stock: "in_stock" },
  "tz-bitdefender-total-security": { name: "Bitdefender Total Security", label: "1 account, 5 devices, 1-year subscription", aed: 190, usd: 52, stock: "in_stock" },
  "tz-acrobat-pro-1-year": { name: "Acrobat Pro", label: "1-year subscription, with admin portal", aed: 1140, usd: 311, stock: "in_stock" },
  "tz-creative-cloud-1-year": { name: "Creative Cloud", label: "1-year subscription, with admin portal", aed: 5025, usd: 1369, stock: "in_stock" },
  "tz-bim-forma-design-collaboration-1-year": { name: "BIM Forma Design Collaboration", label: "1-year subscription", aed: 2350, usd: 640, stock: "in_stock" },
  "tz-autocad-lt-1-year": { name: "AutoCAD LT", label: "1-year subscription, individual license, without admin portal", aed: 1225, usd: 334, stock: "in_stock" },
  "tz-autocad-specialized-toolset-1-year": { name: "AutoCAD with specialized toolset", label: "1-year subscription, commercial version", aed: 3185, usd: 868, stock: "in_stock" },
};

test("the catalogue file holds exactly the PDF's products, prices and availability", () => {
  const doc = loadTresbizzCatalogue();
  assert.deepEqual(doc.products.map((p) => p.id).sort(), Object.keys(EXPECTED).sort(), "no product added or missing");
  for (const p of doc.products) {
    const e = EXPECTED[p.id];
    assert.equal(p.name, e.name, p.id);
    assert.equal(p.variantLabel, e.label, p.id);
    assert.equal(p.availability, e.stock, p.id);
    assert.equal(p.prices.AED ?? null, e.aed === null ? null : e.aed * 100, `${p.id} AED`);
    assert.equal(p.prices.USD ?? null, e.usd === null ? null : e.usd * 100, `${p.id} USD`);
    assert.ok(p.pdfPage === 3 || p.pdfPage === 4);
  }
});

test("Windows 10 Professional Media Pack stays out of stock with no price; nothing else is", () => {
  const doc = loadTresbizzCatalogue();
  const out = doc.products.filter((p) => p.availability === "out_of_stock");
  assert.deepEqual(out.map((p) => p.id), ["tz-windows-10-professional-media-pack"]);
  assert.deepEqual(out[0].prices, {});
});

test("subscription terms come only from the document; no licence type or term is invented for 'Digital License' items", () => {
  const doc = loadTresbizzCatalogue();
  for (const p of doc.products) {
    if (p.variantLabel.includes("1-year")) assert.deepEqual([p.licenceType, p.termMonths], ["subscription", 12], p.id);
    else assert.deepEqual([p.licenceType, p.termMonths], [null, null], `${p.id}: the PDF does not say perpetual`);
  }
  assert.equal(doc.products.find((p) => p.id === "tz-bitdefender-total-security")!.devices, 5);
});

test("validation refuses fractional cents, an unknown currency, duplicates and a price on an out-of-stock product", () => {
  const good = loadTresbizzCatalogue();
  const clone = (): TresbizzCatalogue => JSON.parse(JSON.stringify(good));
  const mutate = (f: (d: TresbizzCatalogue) => void) => { const d = clone(); f(d); return () => validateTresbizzCatalogue(d); };
  assert.throws(mutate((d) => { d.products[0].prices.USD = 4150; }), /whole currency units/);
  assert.throws(mutate((d) => { d.products[0].prices.EUR = 4100; }), /unexpected currency/);
  assert.throws(mutate((d) => { d.products[1] = { ...d.products[0] }; }), /duplicate/);
  assert.throws(mutate((d) => { d.products[1].prices = { AED: 100, USD: 100 }; }), /out-of-stock/);
  assert.throws(mutate((d) => { delete d.products[0].prices.AED; }), /both the AED and the USD/);
});

test("UAE VAT: 5% on top of the listed price (prices exclude VAT), in whole cents, in one currency at a time", () => {
  const config = { rules: [{ id: "ae-standard", country: "AE", taxClass: "standard" as const, rateBps: 500 }] };
  const doc = loadTresbizzCatalogue();
  for (const cur of ["AED", "USD"] as const) {
    for (const p of doc.products.filter((x) => x.prices[cur])) {
      const net = p.prices[cur]!;
      const r = calculateTax({ config, country: "AE", taxClass: "standard", amountCents: net, amountIncludesTax: false });
      assert.equal(r.status, "calculated");
      if (r.status === "calculated") assert.deepEqual([r.netCents, r.taxCents, r.grossCents], [net, Math.round(net * 0.05), net + Math.round(net * 0.05)], `${p.id} ${cur}`);
    }
  }
  // Worked example: Windows 11 Professional Digital License, USD 48.00 + 5% = USD 50.40
  assert.deepEqual(calculateTax({ config, country: "AE", taxClass: "standard", amountCents: 4800, amountIncludesTax: false }), { status: "calculated", ruleId: "ae-standard", rateBps: 500, netCents: 4800, taxCents: 240, grossCents: 5040 });
  // A country with no configured rule gets no guessed rate.
  assert.equal(calculateTax({ config, country: "GB", taxClass: "standard", amountCents: 4800, amountIncludesTax: false }).status, "no_rule");
});
