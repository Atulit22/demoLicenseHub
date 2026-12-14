// Storefront primary navigation: names, order, menu depth and grouped product lists. DATA ONLY.
//
// Nothing here is a product record. An item names a product the storefront wants to show; `slug` says
// which catalogue record it is (see lib/navigation.ts, which resolves it). An item whose slug is missing
// or not in the catalogue yet still appears, linking to a catalogue search, and starts linking to the
// product page the moment the commercial catalogue / import pipeline creates a record with that slug.
// No price, discount or stock is ever stored here.

export interface NavItemRef {
  /** Display name. */
  label: string;
  /** Catalogue product slug (current or previous). Leave out until the record exists. */
  slug?: string;
  /** Overrides the default link (a catalogue search for the label). */
  href?: string;
}

export interface NavSectionConfig {
  title?: string;
  items: NavItemRef[];
}

export interface NavItemConfig {
  slug: string;
  label: string;
  /** "By Category" pills. */
  categoryLinks: NavItemRef[];
  /** "Best selling / Featured" lists, optionally grouped under headings. */
  sections: NavSectionConfig[];
  /** Product shown in the promotional tile; falls back to the first resolvable featured product. */
  promo?: { slug: string };
  /** "View All" destination. */
  viewAll: string;
}

const BASE = "/products";

// One menu per Tresbizz category (the client's price list). Every product slug and every category/subcategory below exists in
// data/catalogue/tresbizz/pdf-catalogue.json; src/lib/navigation.tresbizz.test.ts fails if that stops being true.
export const PRIMARY_NAVIGATION: NavItemConfig[] = [
  {
    slug: "windows",
    label: "Windows",
    categoryLinks: [
      { label: "Windows 10", href: `${BASE}?category=windows&subcategory=windows-10` },
      { label: "Windows 11", href: `${BASE}?category=windows&subcategory=windows-11` },
    ],
    sections: [
      {
        title: "Products",
        items: [
          { label: "Windows 10 Professional (Digital License)", slug: "tz-windows-10-professional-digital" },
          { label: "Windows 10 Professional (Media Pack)", slug: "tz-windows-10-professional-media-pack" },
          { label: "Windows 11 Professional (Digital License)", slug: "tz-windows-11-professional-digital" },
          { label: "Windows 11 Professional (Media Pack)", slug: "tz-windows-11-professional-media-pack" },
        ],
      },
    ],
    promo: { slug: "tz-windows-10-professional-digital" },
    viewAll: `${BASE}?category=windows`,
  },
  {
    slug: "operating-systems",
    label: "Operating Systems",
    categoryLinks: [
      { label: "SQL Server", href: `${BASE}?category=operating-systems&subcategory=sql-server` },
      { label: "Windows Server", href: `${BASE}?category=operating-systems&subcategory=windows-server` },
    ],
    sections: [
      {
        title: "Products",
        items: [
          { label: "SQL Server Standard 2014", slug: "tz-sql-server-standard-2014" },
          { label: "SQL Server Standard 2017", slug: "tz-sql-server-standard-2017" },
          { label: "SQL Server Standard 2019", slug: "tz-sql-server-standard-2019" },
          { label: "SQL Server Standard 2022", slug: "tz-sql-server-standard-2022" },
          { label: "Windows Server 2022 Standard", slug: "tz-windows-server-2022-standard" },
          { label: "Windows Server 2026 Standard", slug: "tz-windows-server-2026-standard" },
        ],
      },
    ],
    promo: { slug: "tz-sql-server-standard-2014" },
    viewAll: `${BASE}?category=operating-systems`,
  },
  {
    slug: "productivity",
    label: "Productivity",
    categoryLinks: [
      { label: "Office apps", href: `${BASE}?category=productivity&subcategory=office-apps` },
    ],
    sections: [
      {
        title: "Products",
        items: [
          { label: "Office Professional Plus 2021", slug: "tz-office-professional-plus-2021" },
          { label: "Project Standard 2024", slug: "tz-project-standard-2024" },
          { label: "Visio Professional 2019", slug: "tz-visio-professional-2019" },
          { label: "Visio Professional 2021", slug: "tz-visio-professional-2021" },
        ],
      },
    ],
    promo: { slug: "tz-office-professional-plus-2021" },
    viewAll: `${BASE}?category=productivity`,
  },
  {
    slug: "creative",
    label: "Creative",
    categoryLinks: [
      { label: "Creative suites", href: `${BASE}?category=design-creative&subcategory=creative-suites` },
      { label: "PDF & documents", href: `${BASE}?category=design-creative&subcategory=pdf-documents` },
    ],
    sections: [
      {
        title: "Products",
        items: [
          { label: "Acrobat Pro", slug: "tz-acrobat-pro-1-year" },
          { label: "Creative Cloud", slug: "tz-creative-cloud-1-year" },
        ],
      },
    ],
    promo: { slug: "tz-acrobat-pro-1-year" },
    viewAll: `${BASE}?category=design-creative`,
  },
  {
    slug: "design-engineering",
    label: "Design & Engineering",
    categoryLinks: [
      { label: "Building design", href: `${BASE}?category=design-engineering&subcategory=building-design` },
      { label: "CAD & drafting", href: `${BASE}?category=design-engineering&subcategory=cad-drafting` },
    ],
    sections: [
      {
        title: "Products",
        items: [
          { label: "BIM Forma Design Collaboration", slug: "tz-bim-forma-design-collaboration-1-year" },
          { label: "AutoCAD LT", slug: "tz-autocad-lt-1-year" },
          { label: "AutoCAD with specialized toolset", slug: "tz-autocad-specialized-toolset-1-year" },
        ],
      },
    ],
    promo: { slug: "tz-bim-forma-design-collaboration-1-year" },
    viewAll: `${BASE}?category=design-engineering`,
  },
  {
    slug: "security",
    label: "Security",
    categoryLinks: [
      { label: "Antivirus & security", href: `${BASE}?category=security` },
    ],
    sections: [
      {
        title: "Products",
        items: [
          { label: "Bitdefender Total Security", slug: "tz-bitdefender-total-security" },
        ],
      },
    ],
    promo: { slug: "tz-bitdefender-total-security" },
    viewAll: `${BASE}?category=security`,
  },
];
