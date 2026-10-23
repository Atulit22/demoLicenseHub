import type { DirectoryEntry } from "@/types/catalogue";
import { cx } from "@/lib/cx";
import { CategoryItem } from "./CategoryItem";

/**
 * Five-column grid with two wide tiles (first and last) so eight categories fill two rows exactly:
 * [wide · · ·] / [· · · wide]. Wide tiles carry product artwork; the rest carry icons.
 */
const WIDE = new Set([0, 7]);

export function CategoryGrid({ entries }: { entries: DirectoryEntry[] }) {
  return (
    <ul className="grid grid-flow-dense gap-4 sm:grid-cols-2 lg:grid-cols-5">
      {entries.map((c, i) => {
        const wide = entries.length === 8 && WIDE.has(i);
        return (
          <li key={c.slug} className={cx(wide && "sm:col-span-2")}>
            <CategoryItem entry={c} wide={wide} />
          </li>
        );
      })}
    </ul>
  );
}
