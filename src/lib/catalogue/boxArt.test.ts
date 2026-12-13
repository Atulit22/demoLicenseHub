import assert from "node:assert/strict";
import { test } from "node:test";
import { boxSpecFor, layoutTitle, printedName } from "./boxArt";

const p = (name: string, publisher: string, category: string, extra: Record<string, unknown> = {}) => ({
  name,
  publisher: { slug: publisher.toLowerCase(), name: publisher },
  category: { slug: category, name: category },
  edition: null,
  kind: "licence" as const,
  licenceType: null,
  ...extra,
});

test("each brand family gets its own colourway and glyph", () => {
  const windows = boxSpecFor(p("Microsoft Windows 11 Pro", "Microsoft", "windows"));
  const office = boxSpecFor(p("Microsoft Office 2024", "Microsoft", "productivity"));
  const ps = boxSpecFor(p("Adobe Photoshop", "Adobe", "design-creative"));
  const av = boxSpecFor(p("Acme Antivirus", "Acme", "security"));
  assert.deepEqual([windows.glyph, office.glyph, ps.glyph, av.glyph], ["panes", "office", "app", "shield"]);
  assert.equal(new Set([windows.from, office.from, ps.from, av.from]).size, 4);
  assert.equal(ps.app?.letters, "Ps");
});

test("unknown publishers fall back to their category palette, never throw", () => {
  const s = boxSpecFor(p("Some Tool", "Nobody", "no-such-category"));
  assert.equal(s.brand, "generic");
  assert.match(s.from, /^#[0-9a-f]{6}$/);
});

test("the publisher prefix is dropped from the printed name, but only when something meaningful remains", () => {
  assert.equal(printedName({ name: "Microsoft Windows 11 Pro", publisher: { slug: "microsoft", name: "Microsoft" } }), "Windows 11 Pro");
  assert.equal(printedName({ name: "Microsoft 365", publisher: { slug: "microsoft", name: "Microsoft" } }), "365".length < 4 ? "Microsoft 365" : "365");
});

test("title layout wraps, caps lines and shrinks long names to fit", () => {
  const short = layoutTitle("Windows 11 Pro");
  assert.ok(short.lines.length <= 2 && short.size >= 26);
  const long = layoutTitle("Architecture, Engineering & Construction Collection Extended Edition 2025 Annual");
  assert.ok(long.lines.length <= 4);
  assert.ok(long.lines.at(-1)!.endsWith("…"));
  assert.ok(long.size >= 18);
});

test("ribbon states only what the catalogue states", () => {
  assert.equal(boxSpecFor(p("X", "Y", "utilities")).ribbon, null);
  assert.equal(boxSpecFor(p("X", "Y", "utilities", { edition: "Pro" })).ribbon, "Pro");
  assert.equal(boxSpecFor(p("X", "Y", "utilities", { licenceType: "subscription" })).ribbon, "Subscription");
});

// Page weight guard (measured 2026-12-13, production build): a server component that renders the box art ships its SVG twice, once in the HTML and once in
// the RSC payload. The art components are therefore client components (their output is in the HTML only) and the server-rendered card hands them a
// narrow `artFields(product)` object rather than the whole product. Reverting either puts /products back at ~704 KB.
test("the card artwork is a client component fed only the fields it prints", async () => {
  const { readFileSync } = await import("node:fs");
  for (const f of ["src/components/catalogue/ProductBox3D.tsx", "src/components/catalogue/ProductArtwork.tsx"]) {
    assert.match(readFileSync(f, "utf8").replace(/^﻿/, ""), /^"use client";/, `${f} must stay a client component`);
  }
  const card = readFileSync("src/components/catalogue/ProductCard.tsx", "utf8");
  assert.match(card, /<ProductBox3D product=\{artFields\(product\)\}/);
  assert.match(card, /<ProductArtwork product=\{artFields\(product\)\}/);
});

test("artFields keeps exactly what the artwork reads", async () => {
  const { artFields } = await import("./boxArt");
  const full = { ...p("Photoshop", "Adobe", "creative"), priceCents: 100, listPriceCents: 200, image: null, description: "x".repeat(500), slug: "ps" };
  const out = artFields(full as never);
  assert.deepEqual(Object.keys(out).sort(), ["category", "edition", "image", "kind", "licenceType", "listPriceCents", "name", "priceCents", "publisher"]);
  assert.equal(out.name, "Photoshop");
});
