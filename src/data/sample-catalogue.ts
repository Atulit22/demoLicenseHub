// TEST FIXTURE ONLY. Not served by the storefront (src/lib/catalogue/source.ts has no fallback); kept for the automated tests.
// All names are fictional on purpose.
// Temporary development data. The storefront reads it only through sample-adapter.ts, and only while no approved catalogue exists.

import type { Category, LicenceType, Publisher, Region } from "@/types/catalogue";

/** Shape of the temporary sample records. Converted to the production Product model by sample-adapter.ts. */
export interface SampleProduct {
  slug: string;
  name: string;
  publisher: string; // publisher slug
  category: string; // category slug
  description: string;
  licenceType: LicenceType;
  termMonths: number | null;
  region: Region;
  devices: number | "unlimited";
  users: number;
  priceCents: number;
  listPriceCents?: number;
  stock: number; // unit count; the adapter turns it into an availability status
  featured?: boolean;
}

export const publishers: Publisher[] = [
  { slug: "demosoft", name: "DemoSoft", description: "Office, document and study software." },
  { slug: "demoshield", name: "DemoShield", description: "Antivirus and endpoint protection." },
  { slug: "demovault", name: "DemoVault", description: "Password management and disk encryption." },
  { slug: "demoforge", name: "DemoForge", description: "System maintenance and clean-up utilities." },
  { slug: "democode", name: "DemoCode", description: "Developer environments and database tools." },
  { slug: "democloud", name: "DemoCloud", description: "Cloud backup and team file storage." },
  { slug: "demopixel", name: "DemoPixel", description: "Photo, vector and video editing." },
  { slug: "demoworks", name: "DemoWorks", description: "Accounting, planning and customer management." },
];

export const categories: Category[] = [
  { slug: "productivity", name: "Productivity & Office", description: "Documents, spreadsheets and PDF tools." },
  { slug: "security", name: "Security", description: "Antivirus, encryption and password protection." },
  { slug: "developer-tools", name: "Developer Tools", description: "Code editors and database clients." },
  { slug: "backup-storage", name: "Backup & Storage", description: "Back up, sync and share files." },
  { slug: "design-creative", name: "Design & Creative", description: "Photo, vector and video editing." },
  { slug: "utilities", name: "System Utilities", description: "Clean-up and maintenance for desktop PCs." },
  { slug: "business", name: "Business & Accounting", description: "Bookkeeping, planning and CRM." },
  { slug: "education", name: "Education", description: "Study and reference tools." },
];

export const products: SampleProduct[] = [
  {
    slug: "demosoft-office-suite", name: "DemoSoft Office Suite", publisher: "demosoft", category: "productivity",
    description: "Word processor, spreadsheet and presentation tools in a single one-time licence.",
    licenceType: "perpetual", termMonths: null, region: "EU", devices: 1, users: 1, priceCents: 12900, stock: 24, featured: true,
  },
  {
    slug: "demosoft-office-cloud-family", name: "DemoSoft Office Cloud Family", publisher: "demosoft", category: "productivity",
    description: "Office apps plus 1 TB of cloud storage per person for up to five people.",
    licenceType: "subscription", termMonths: 12, region: "EU", devices: 5, users: 5, priceCents: 5900, stock: 40, featured: true,
  },
  {
    slug: "demosoft-pdf-pro", name: "DemoSoft PDF Pro", publisher: "demosoft", category: "productivity",
    description: "Pre-owned perpetual licence of a PDF editor: edit text, merge files, fill and sign forms.",
    licenceType: "second-hand", termMonths: null, region: "EU", devices: 1, users: 1, priceCents: 3900, stock: 2,
  },
  {
    slug: "demosoft-study-suite", name: "DemoSoft Study Suite", publisher: "demosoft", category: "education",
    description: "Flashcards, a citation manager and an offline note editor for students.",
    licenceType: "perpetual", termMonths: null, region: "EU", devices: 2, users: 1, priceCents: 3900, stock: 11,
  },
  {
    slug: "demoshield-total-security", name: "DemoShield Total Security", publisher: "demoshield", category: "security",
    description: "Antivirus, firewall and safe browsing for computers and phones.",
    licenceType: "subscription", termMonths: 12, region: "EU", devices: 5, users: 1, priceCents: 3900, stock: 60, featured: true,
  },
  {
    slug: "demoshield-endpoint-protection", name: "DemoShield Endpoint Protection", publisher: "demoshield", category: "security",
    description: "Business endpoint protection with ransomware rollback and a central dashboard.",
    licenceType: "subscription", termMonths: 12, region: "EU", devices: 10, users: 1, priceCents: 6900, stock: 18,
  },
  {
    slug: "demovault-password-manager", name: "DemoVault Password Manager", publisher: "demovault", category: "security",
    description: "Encrypted password vault with autofill and breach alerts.",
    licenceType: "subscription", termMonths: 12, region: "WW", devices: "unlimited", users: 1, priceCents: 1500, stock: 0,
  },
  {
    slug: "demovault-disk-encryption", name: "DemoVault Disk Encryption", publisher: "demovault", category: "security",
    description: "Full-disk and removable-drive encryption with pre-boot authentication.",
    licenceType: "perpetual", termMonths: null, region: "APAC", devices: 3, users: 1, priceCents: 6900, stock: 3,
  },
  {
    slug: "democode-developer-studio", name: "DemoCode Developer Studio", publisher: "democode", category: "developer-tools",
    description: "Multi-language code editor with debugging, profiling and remote development.",
    licenceType: "subscription", termMonths: 12, region: "WW", devices: 3, users: 1, priceCents: 24900, stock: 12, featured: true,
  },
  {
    slug: "democode-database-client", name: "DemoCode Database Client", publisher: "democode", category: "developer-tools",
    description: "Visual client for relational databases with query profiling and schema comparison.",
    licenceType: "perpetual", termMonths: null, region: "EU", devices: 2, users: 1, priceCents: 8900, stock: 9,
  },
  {
    slug: "democloud-backup", name: "DemoCloud Backup", publisher: "democloud", category: "backup-storage",
    description: "Automatic encrypted file and disk-image backup with 2 TB of storage.",
    licenceType: "subscription", termMonths: 12, region: "EU", devices: 3, users: 1, priceCents: 4900, stock: 30, featured: true,
  },
  {
    slug: "democloud-team-drive", name: "DemoCloud Team Drive", publisher: "democloud", category: "backup-storage",
    description: "Shared team storage with folder permissions and an audit log for ten users.",
    licenceType: "subscription", termMonths: 12, region: "DACH", devices: 50, users: 10, priceCents: 19900, stock: 6,
  },
  {
    slug: "demopixel-photo-studio", name: "DemoPixel Photo Studio", publisher: "demopixel", category: "design-creative",
    description: "Layer-based photo editing with RAW development and batch export.",
    licenceType: "perpetual", termMonths: null, region: "EU", devices: 2, users: 1, priceCents: 7900, stock: 15, featured: true,
  },
  {
    slug: "demopixel-vector-studio", name: "DemoPixel Vector Studio", publisher: "demopixel", category: "design-creative",
    description: "Vector illustration for logos, icons and print layouts with unlimited artboards.",
    licenceType: "perpetual", termMonths: null, region: "US", devices: 1, users: 1, priceCents: 9900, stock: 3,
  },
  {
    slug: "demopixel-video-studio", name: "DemoPixel Video Studio", publisher: "demopixel", category: "design-creative",
    description: "Multi-track video editing with colour grading and 4K export.",
    licenceType: "perpetual", termMonths: null, region: "EU", devices: 1, users: 1, priceCents: 11900, stock: 9,
  },
  {
    slug: "demoforge-system-optimizer", name: "DemoForge System Optimizer", publisher: "demoforge", category: "utilities",
    description: "Removes temporary files, manages start-up programmes and checks driver age.",
    licenceType: "subscription", termMonths: 12, region: "WW", devices: 3, users: 1, priceCents: 2900, stock: 20, featured: true,
  },
  {
    slug: "demoforge-disk-cleaner", name: "DemoForge Disk Cleaner", publisher: "demoforge", category: "utilities",
    description: "Finds duplicate files and oversized folders so you can free disk space.",
    licenceType: "perpetual", termMonths: null, region: "EU", devices: 1, users: 1, priceCents: 1900, stock: 8,
  },
  {
    slug: "demoworks-accounting", name: "DemoWorks Accounting", publisher: "demoworks", category: "business",
    description: "Invoicing, bank reconciliation and VAT return preparation for small businesses.",
    licenceType: "subscription", termMonths: 12, region: "EU", devices: 3, users: 3, priceCents: 17900, stock: 10, featured: true,
  },
  {
    slug: "demoworks-project-planner", name: "DemoWorks Project Planner", publisher: "demoworks", category: "business",
    description: "Gantt charts, task boards and resource planning for teams of five.",
    licenceType: "subscription", termMonths: 12, region: "UK", devices: 5, users: 5, priceCents: 11900, stock: 4,
  },
  {
    slug: "demoworks-crm-essentials", name: "DemoWorks CRM Essentials", publisher: "demoworks", category: "business",
    description: "Contacts, deals and a visual sales pipeline for small sales teams.",
    licenceType: "subscription", termMonths: 12, region: "DACH", devices: 5, users: 5, priceCents: 13900, stock: 7,
  },
];
