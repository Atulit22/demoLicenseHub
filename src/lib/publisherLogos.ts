import { readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Publisher logos that have actually been supplied: every `public/publishers/<publisher-slug>.svg` file, keyed by slug.
 * A publisher with no file here gets no logo (never a placeholder), so adding a logo is just dropping the SVG in that
 * folder and recording its source and permission in docs/external-assets.md. Logos should be single-colour SVGs: they
 * are drawn as a mask and take the colour of the publisher name beside them. Server-only (reads the filesystem).
 */
export function publisherLogos(): Record<string, string> {
  try {
    const dir = join(process.cwd(), "public", "publishers");
    return Object.fromEntries(
      readdirSync(dir)
        .filter((f) => /^[a-z0-9-]+\.svg$/.test(f))
        .map((f) => [f.slice(0, -4), `/publishers/${f}`]),
    );
  } catch {
    return {};
  }
}
