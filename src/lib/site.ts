// Names, copy and navigation that may change; keep them out of JSX.

export const site = {
  brand: "LicenseHub",
  name: "LicenseHub",
  tagline: "Software licenses, simplified.",
  description: "A software catalogue with the licence type, term and platform stated up front.",
  /**
   * Shown wherever a product is listed but LicenseHub has not confirmed supply or a price. Listing a
   * product here does not mean LicenseHub is an authorised reseller of it.
   */
  referenceNotice: "Listed for reference. LicenseHub has not confirmed supply or pricing for this product, so it cannot be ordered yet.",
  trademarkNotice: "Product names and trademarks belong to their owners. A listing does not mean LicenseHub is an authorised reseller.",
  /** Short price qualifier used next to prices. */
  priceNote: "excl. VAT",
  /** Shown wherever totals appear. The tax engine is a later phase, so no rate is shown. */
  vatNote: "VAT calculated at checkout",
  /**
   * Legal and contact details, shown in the footer only for the fields that are set. Left null on
   * purpose: they come from LicenseHub, and nothing here may be invented.
   */
  company: {
    legalName: null as string | null,
    address: null as string | null,
    vatId: null as string | null,
    supportEmail: null as string | null,
  },
};

export const mainNav = [
  { label: "Products", href: "/products" },
  { label: "Categories", href: "/categories" },
  { label: "Publishers", href: "/publishers" },
] as const;

export const utilityNav = [{ label: "Help centre", href: "/help" }] as const;

export const footerGroups = [
  { title: "Catalogue", links: mainNav },
  {
    title: "Help",
    links: [
      { label: "Help centre", href: "/help" },
      { label: "Licence types", href: "/help#licence-types" },
      { label: "Regions", href: "/help#regions" },
      { label: "Availability", href: "/help#availability" },
    ],
  },
  {
    title: "Your lists",
    links: [
      { label: "Saved products", href: "/wishlist" },
      { label: "Compare", href: "/compare" },
      { label: "Basket", href: "/checkout" },
    ],
  },
] as const;

export const notYetAvailable = "Not available yet";

