// Names, copy and navigation that may change; keep them out of JSX.

/**
 * Where the catalogue data comes from. Everything that describes the data (top strip,
 * notices, page captions) reads this, so no screen claims "client data" before it is loaded.
 * Set to "client" when the client's own catalogue replaces src/data/sample-catalogue.ts.
 */
export type CatalogueSource = "placeholder" | "client";
export const catalogueSource = "placeholder" as CatalogueSource;
const fromClient = catalogueSource === "client";

export const site = {
  brand: "LicenseHub",
  name: "LicenseHub Demo",
  tagline: "Digital software licences",
  demoStrip: `DEMO ENVIRONMENT · ${fromClient ? "CLIENT CATALOGUE DATA" : "SAMPLE CATALOGUE DATA"} · NOT FOR PURCHASE`,
  catalogueLabel: fromClient ? "Client catalogue" : "Sample catalogue",
  priceLabel: "Demo price",
  priceNote: "Demo price · excl. VAT",
  availabilityNote: "Demo availability",
  footerLine: "Demonstration storefront — not a live commercial service.",
  footerEvaluation: "Catalogue information is shown for demonstration and evaluation purposes.",
  footerDetails: "Company, VAT and commercial details to be configured for production.",
  publishersNote: fromClient
    ? "Publishers in the catalogue provided for this demonstration."
    : "Placeholder publishers. None of them represents a real company or commercial relationship.",
  demoNotice: fromClient
    ? "This website is a demonstration environment. The catalogue is based on information provided by the client and is shown for demonstration and evaluation only. No product can be purchased."
    : "This website is a demonstration environment. The catalogue currently contains placeholder data that will be replaced with the client's catalogue information. No product can be purchased.",
};

export const mainNav = [
  { label: "Products", href: "/products" },
  { label: "Categories", href: "/categories" },
  { label: "Publishers", href: "/publishers" },
] as const;

export const footerGroups = [
  { title: "Catalogue", links: mainNav },
  {
    title: "Information",
    links: [
      { label: "Demonstration notice", href: "/demo-notice" },
      { label: "Licence types and regions", href: "/#licence-types" },
    ],
  },
  {
    title: "This demo",
    links: [
      { label: "Catalogue data", href: "/demo-notice#catalogue-data" },
      { label: "Demo checkout", href: "/demo-notice#checkout" },
    ],
  },
] as const;

export const notYetAvailable = "Not available in this demo yet";
