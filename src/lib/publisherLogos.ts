import { readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Publisher logos that have actually been supplied: every `public/publishers/<publisher-slug>.svg` file, keyed by slug.
 * A publisher with no file here gets no logo (never a placeholder), so adding a logo is just dropping the SVG in that
 * folder and recording its source and permission in docs/external-assets.md. Single-colour SVGs are drawn as a mask in the
 * publisher name's colour; a full-colour `<slug>.png` wordmark is shown as-is on a white chip and replaces the name. Server-only (reads the filesystem).
 */
export function publisherLogos(): Record<string, string> {
  try {
    const dir = join(process.cwd(), "public", "publishers");
    return Object.fromEntries(
      readdirSync(dir)
        .filter((f) => /^[a-z0-9-]+\.(svg|png)$/.test(f))
        .sort((a, b) => Number(a.endsWith(".png")) - Number(b.endsWith(".png"))) // a full-colour .png wins over a mono .svg
        .map((f) => [f.slice(0, f.lastIndexOf(".")), `/publishers/${f}`]),
    );
  } catch {
    return {};
  }
}
