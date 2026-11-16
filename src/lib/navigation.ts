// Header navigation view-model. The structure comes from navigation.config.ts; this file resolves it
// against the catalogue and hands plain data to the client menus. No React. SERVER-ONLY (catalogue access).
//
// Resolution rules:
//  - an item with a slug that exists in the catalogue links to its product page;
//  - any other item links to a catalogue search for its name and is marked unlisted, so nothing is
//    presented as available that the catalogue does not hold;
//  - the promo tile shows a product only when one resolves, and shows a price, previous price and saving
//    only when the record carries them (see lib/format discountPercent / canPurchase).

import { cardFacts, canPurchase, discountPercent } from "./format";
import type { NavItemRef } from "./navigation.config";
import { getNavigationConfig } from "./navigationStore";
import { getProductsBySlugs } from "./catalogue";
import type { ProductView } from "@/types/catalogue";

export interface NavLink {
  label: string;
  href: string;
  /** False when the item names a product the catalogue does not hold yet (the link is a search). */
  listed?: boolean;
}

export interface NavSection {
  title?: string;
  links: NavLink[];
}

/** A real catalogue product for the promotional tile. Price fields stay null when the catalogue has none. */
export interface NavPromo {
  /** "Deal" only when the record has a genuine reduction; otherwise "Featured product". */
  eyebrow: string;
  title: string;
  publisher: string;
  variant: string | null;
  /** Licence type, term and platform as the catalogue states them. */
  facts: string;
  href: string;
  category: string;
  priceCents: number | null;
  listPriceCents: number | null;
  image: { src: string; alt: string } | null;
  purchasable: boolean;
}

export interface NavMenu {
  id: string;
  label: string;
  categoryLinks: NavLink[];
  sections: NavSection[];
  /** Null renders the neutral "featured product" placeholder. */
  promo: NavPromo | null;
  viewAll: NavLink;
}

const search = (label: string) => `/products?q=${encodeURIComponent(label)}`;

function toPromo(p: ProductView): NavPromo {
  const deal = discountPercent(p.priceCents, p.listPriceCents) > 0 && canPurchase(p.availability.status);
  const facts = cardFacts(p);
  return {
    eyebrow: deal ? "Deal" : "Featured product",
    title: p.name,
    publisher: p.publisher.name,
    variant: p.variantLabel,
    facts: [...facts.primary, ...facts.secondary].join(" · "),
    href: `/products/${p.slug}`,
    category: p.category.slug,
    priceCents: p.priceCents,
    listPriceCents: deal ? p.listPriceCents : null,
    image: p.image,
    purchasable: canPurchase(p.availability.status),
  };
}

async function build(): Promise<NavMenu[]> {
  const PRIMARY_NAVIGATION = await getNavigationConfig();
  // ONE catalogue query for every slug the menus mention (not one per item).
  const slugs = PRIMARY_NAVIGATION.flatMap((n) => [...n.categoryLinks, ...n.sections.flatMap((s) => s.items)].map((i) => i.slug).concat(n.promo?.slug)).filter((s): s is string => Boolean(s));
  const found = await getProductsBySlugs(slugs);
  const lookup = async (slug: string): Promise<ProductView | null> => found[slug] ?? null;
  const resolveRef = async (ref: NavItemRef): Promise<{ link: NavLink; product: ProductView | null }> => {
    const product = ref.slug ? await lookup(ref.slug) : null;
    if (product) return { link: { label: ref.label, href: `/products/${product.slug}`, listed: true }, product };
    return { link: { label: ref.label, href: ref.href ?? search(ref.label), listed: Boolean(ref.href) }, product: null };
  };

  return Promise.all(
    PRIMARY_NAVIGATION.map(async (item): Promise<NavMenu> => {
      const categoryLinks = (await Promise.all(item.categoryLinks.map((c) => resolveRef(c)))).map((r) => r.link);
      const sections = await Promise.all(
        item.sections.map(async (s) => {
          const refs = await Promise.all(s.items.map((i) => resolveRef(i)));
          return { title: s.title, links: refs.map((r) => r.link), products: refs.map((r) => r.product).filter((p): p is ProductView => p !== null) };
        }),
      );

      // Promo: a genuine deal among the resolved products, else the configured product, else the first one.
      const resolved = sections.flatMap((s) => s.products);
      const configured = item.promo ? await lookup(item.promo.slug) : null;
      const deal = resolved.find((p) => discountPercent(p.priceCents, p.listPriceCents) > 0 && canPurchase(p.availability.status));
      const promoProduct = deal ?? configured ?? resolved[0] ?? null;

      return {
        id: item.slug,
        label: item.label,
        categoryLinks,
        sections: sections.map(({ title, links }) => ({ title, links })),
        promo: promoProduct ? toPromo(promoProduct) : null,
        viewAll: { label: "View All", href: item.viewAll },
      };
    }),
  );
}

export const buildNavMenus = build;
