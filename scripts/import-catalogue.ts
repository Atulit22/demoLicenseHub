// Catalogue importer: SOURCE -> PARSER -> NORMALIZER -> VALIDATOR -> STAGED CATALOGUE (+ report).
//
//   node scripts/import-catalogue.ts --source <file|dir> --website <name> --price-basis net|gross [options]
//
// Reads an authorised export (JSON, CSV, XML, saved HTML pages) from disk. It never makes a network
// request and never touches src/ or the approved catalogue. Output goes to a staging folder; review
// it with `npm run catalogue:diff`, then publish it with `npm run catalogue:approve`.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseSource } from "./catalogue/parsers/index.ts";
import { formatReport, runPipeline } from "./catalogue/pipeline.ts";
import { renameSlug, validateSlugMap, type SlugMap } from "./catalogue/slugmap.ts";
import type { FieldMapping, SourceFormat } from "./catalogue/types.ts";

const FORMATS = ["auto", "json", "csv", "xml", "html", "xlsx"];
const USAGE = `Usage: node scripts/import-catalogue.ts --source <file|dir> --website <name> --price-basis net|gross [options]

  --source <path>        export file, or a directory of saved pages (required)
  --website <name>       source name recorded on every product (required)
  --price-basis <b>      "net" if the source prices exclude VAT, "gross" if they include it (required).
                         The storefront adds VAT on top of the stored price, so this must be right.
  --vat-rate-bps <n>     with gross: the VAT rate in basis points used to derive net prices (2000 = 20%)
  --format <fmt>         ${FORMATS.join(" | ")} (default auto, from the file extension)
  --out <dir>            staging directory (default data/catalogue/staging)
  --slug-map <file>      pinned slugs from earlier imports (default data/catalogue/approved/slug-map.json)
  --rename-slug <id=slug>  deliberately change a product's URL; the old slug becomes a redirect alias
  --mapping <file.json>  extra column names per field, e.g. {"price":["Our Price"]}
  --images-authorized    mark all images as cleared for reuse (only with written confirmation)
  --strict               exit with code 1 if any record was skipped or any parse error occurred
  --dry-run              print the report and write nothing`;

function main(): number {
  const { values } = parseArgs({
    options: {
      source: { type: "string" },
      website: { type: "string" },
      "price-basis": { type: "string" },
      "vat-rate-bps": { type: "string" },
      format: { type: "string", default: "auto" },
      out: { type: "string", default: "data/catalogue/staging" },
      "slug-map": { type: "string", default: "data/catalogue/approved/slug-map.json" },
      "rename-slug": { type: "string", multiple: true },
      mapping: { type: "string" },
      "images-authorized": { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help || !values.source || !values.website) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  const basis = values["price-basis"];
  if (basis !== "net" && basis !== "gross") {
    console.error('--price-basis is required: "net" (source prices exclude VAT) or "gross" (include VAT).\n');
    console.error(USAGE);
    return 2;
  }
  const vatRateBps = values["vat-rate-bps"] === undefined ? undefined : Number(values["vat-rate-bps"]);
  if (basis === "gross" && (vatRateBps === undefined || !Number.isInteger(vatRateBps) || vatRateBps < 0 || vatRateBps > 10_000)) {
    console.error('--price-basis gross needs --vat-rate-bps, a whole number of basis points (e.g. 2000 for 20%).');
    return 2;
  }
  if (!FORMATS.includes(values.format as string)) {
    console.error(`Unknown --format "${values.format}". Use one of: ${FORMATS.join(", ")}`);
    return 2;
  }

  const slugFile = resolve(values["slug-map"] as string);
  let slugMap: SlugMap = existsSync(slugFile) ? JSON.parse(readFileSync(slugFile, "utf8")) : {};
  const mapProblems = validateSlugMap(slugMap);
  if (mapProblems.length) {
    console.error(`Slug map ${slugFile} is invalid:\n  ${mapProblems.join("\n  ")}`);
    return 2;
  }
  try {
    for (const spec of values["rename-slug"] ?? []) {
      const [id, slug] = spec.split("=");
      slugMap = renameSlug(slugMap, id, slug ?? "");
    }
  } catch (e) {
    console.error(`--rename-slug: ${(e as Error).message}`);
    return 2;
  }

  const mapping: FieldMapping = values.mapping ? JSON.parse(readFileSync(values.mapping, "utf8")) : {};
  const { format, parsed } = parseSource(resolve(values.source), values.format as SourceFormat | "auto");
  const { catalogue, report, slugMap: nextSlugMap } = runPipeline({
    parsed,
    format,
    sourcePath: values.source,
    slugMap,
    ctx: {
      website: values.website,
      imagesAuthorized: values["images-authorized"] as boolean,
      mapping,
      priceBasis: basis,
      vatRateBps,
      now: new Date().toISOString(),
    },
  });

  console.log(formatReport(report));
  for (const p of report.parsingErrors) console.log(`  parse: ${p.location}: ${p.message}`);
  for (const e of report.invalid) console.log(`  skipped ${e.location} (${e.product ?? "no name"}): ${e.issues.filter((i) => i.level === "error").map((i) => i.code).join(", ")}`);
  for (const d of report.duplicates) console.log(`  duplicate ${d.location} of ${d.duplicateOf}${d.samePrice ? "" : " (different price!)"}`);

  if (!values["dry-run"]) {
    const out = resolve(values.out as string);
    mkdirSync(out, { recursive: true });
    const write = (name: string, data: unknown) => writeFileSync(join(out, name), JSON.stringify(data, null, 2) + "\n");
    write("products.json", catalogue.products);
    write("categories.json", catalogue.categories);
    write("publishers.json", catalogue.publishers);
    write("slug-map.json", nextSlugMap);
    write("report.json", report);
    console.log(`\nWrote products.json, categories.json, publishers.json, slug-map.json, report.json to ${out}`);
    console.log("Next: npm run catalogue:diff, then npm run catalogue:approve");
  }
  return values.strict && (report.recordsSkipped > 0 || report.parsingErrors.length > 0) ? 1 : 0;
}

process.exitCode = main();
