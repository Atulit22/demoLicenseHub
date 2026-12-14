// Names, copy and navigation that may change; keep them out of JSX.

export const site = {
  brand: "Tresbizz",
  name: "Tresbizz",
  tagline: "Software licences, simplified.",
  description: "A software catalogue with the licence type, term and platform stated up front.",
  /**
   * Shown wherever a product is listed but Tresbizz has not confirmed supply or a price. Listing a
   * product here does not mean Tresbizz is an authorised reseller of it.
   */
  referenceNotice: "Listed for reference. Tresbizz has not confirmed supply or pricing for this product, so it cannot be ordered yet.",
  trademarkNotice: "Product names and trademarks belong to their owners. A listing does not mean Tresbizz is an authorised reseller.",
  /** Short price qualifier used next to prices. */
  priceNote: "excl. VAT",
  /** Shown wherever totals appear. The 5% UAE rate is the price list's own statement; the amount charged comes from TAX_RULES_JSON at checkout. */
  vatNote: "5% VAT applies to customers within the UAE; VAT is calculated at checkout",
  /**
   * Legal and contact details, shown in the footer only for the fields that are set. Left null on
   * purpose: they come from Tresbizz, and nothing here may be invented.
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

/** Legal pages, linked from the footer (audit U1). Each page says plainly when its approved text has not been supplied yet. */
export const legalNav = [
  { label: "Terms of Sale", href: "/terms" },
  { label: "Privacy notice", href: "/privacy" },
  { label: "Refunds and withdrawal", href: "/refunds" },
] as const;

export const notYetAvailable = "Not available yet";

