// Header navigation, derived entirely from the catalogue so every link points at a route and filter
// that exists. No React; the server header builds this and hands plain data to the client menus.

import { getAllProducts, getCategoryEntries, getFeaturedProducts, getPublisherEntries } from "./catalogue";
import { LICENCE_TYPE_LABEL } from "./format";
import { LICENCE_TYPES } from "@/types/catalogue";

export interface NavLink {
  label: string;
  href: string;
  /** Short secondary text, e.g. a product count or publisher. */
  hint?: string;
}

export interface NavColumn {
  title?: string;
  /** Makes the column heading a link. */
  href?: string;
  links: NavLink[];
}

export interface NavMenu {
  id: string;
  label: string;
  columns: NavColumn[];
  footer: NavLink;
  /** Category slugs for which this menu is the "current section" (/products?category=…). */
  categories: string[];
  /** Paths for which this menu is the current section. */
  paths: string[];
}

/** How the catalogue's categories are grouped into top-level menus. Slugs that do not exist are ignored. */
const GROUPS = [
  { id: "security", label: "Security", categories: ["security"] },
  { id: "business", label: "Business", categories: ["business", "productivity", "education"] },
  { id: "tools", label: "Developer & Creative", categories: ["developer-tools", "design-creative", "utilities", "backup-storage"] },
] as const;

const MAX_LINKS_PER_COLUMN = 5;
const count = (n: number) => `${n} ${n === 1 ? "product" : "products"}`;

export function buildNavMenus(): NavMenu[] {
  const categories = getCategoryEntries();
  const publishers = getPublisherEntries();
  const products = getAllProducts();
  const categoryBySlug = new Map(categories.map((c) => [c.slug, c]));

  const software: NavMenu = {
    id: "software",
    label: "Software",
    columns: [
      { title: "Categories", href: "/categories", links: categories.map((c) => ({ label: c.name, href: `/products?category=${c.slug}`, hint: String(c.productCount) })) },
      { title: "Featured software", links: getFeaturedProducts(6).map((p) => ({ label: p.name, href: `/products/${p.slug}`, hint: p.publisher.name })) },
      { title: "Licence type", links: LICENCE_TYPES.map((t) => ({ label: LICENCE_TYPE_LABEL[t], href: `/products?type=${t}` })) },
    ],
    footer: { label: "View all products", href: "/products" },
    categories: [],
    paths: ["/categories"],
  };

  const groups = GROUPS.flatMap((g): NavMenu[] => {
    const cats = g.categories.flatMap((slug) => categoryBySlug.get(slug) ?? []);
    if (cats.length === 0) return [];
    const columns: NavColumn[] = cats.map((c) => ({
      title: c.name,
      href: `/products?category=${c.slug}`,
      links: products.filter((p) => p.category.slug === c.slug).slice(0, MAX_LINKS_PER_COLUMN).map((p) => ({ label: p.name, href: `/products/${p.slug}` })),
    }));
    const slugs = new Set(cats.map((c) => c.slug));
    const inGroup = new Set(products.filter((p) => slugs.has(p.category.slug)).map((p) => p.publisher.slug));
    const pubs = publishers.filter((p) => inGroup.has(p.slug));
    if (pubs.length > 0) columns.push({ title: "Publishers", href: "/publishers", links: pubs.map((p) => ({ label: p.name, href: `/products?publisher=${p.slug}`, hint: count(p.productCount) })) });
    const only = cats.length === 1 ? cats[0] : null;
    return [{
      id: g.id,
      label: g.label,
      columns,
      footer: only ? { label: `All ${only.name.toLowerCase()} software`, href: `/products?category=${only.slug}` } : { label: "View all products", href: "/products" },
      categories: cats.map((c) => c.slug),
      paths: [],
    }];
  });

  const half = Math.ceil(publishers.length / 2);
  const publisherLinks: NavLink[] = publishers.map((p) => ({ label: p.name, href: `/products?publisher=${p.slug}`, hint: count(p.productCount) }));
  const publishersMenu: NavMenu = {
    id: "publishers",
    label: "Publishers",
    columns: [
      { title: "Publishers", href: "/publishers", links: publisherLinks.slice(0, half) },
      { title: "More publishers", links: publisherLinks.slice(half) },
    ],
    footer: { label: "All publishers", href: "/publishers" },
    categories: [],
    paths: ["/publishers"],
  };

  return [software, ...groups, publishersMenu];
}
