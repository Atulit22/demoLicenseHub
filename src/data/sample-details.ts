// TEMPORARY DEVELOPMENT DATA. The per-category "included" and "requirements" below are generic
// boilerplate, not product facts. sample-adapter.ts copies them onto each sample product so the
// storefront reads them from the product; they are not a source of truth and must not be reused
// for a real catalogue. Operating systems are described generically on purpose.

export const featuresBySlug: Record<string, string[]> = {
  "demosoft-office-suite": ["Word processor with style and grammar hints", "Spreadsheet with pivot tables and charts", "Presentation designer with reusable templates", "Opens and saves common document formats"],
  "demosoft-office-cloud-family": ["Office apps on desktop, web and mobile", "1 TB of cloud storage for each of five people", "Shared documents with comments and version history", "Updates included for the whole term"],
  "demosoft-pdf-pro": ["Edit text and images inside PDF files", "Merge, split and reorder pages", "Fill in and sign forms", "Text recognition for scanned pages"],
  "demosoft-study-suite": ["Flashcards with spaced repetition", "Citation manager with common reference styles", "Offline note editor with equation input", "Study planner with exam countdowns"],
  "demoshield-total-security": ["Real-time antivirus and anti-ransomware protection", "Two-way firewall", "Safe browsing and phishing protection", "Parental controls and screen-time limits"],
  "demoshield-endpoint-protection": ["Behavioural malware and ransomware detection", "Rollback of files changed by ransomware", "Web filtering for managed devices", "Central dashboard for all protected devices"],
  "demovault-password-manager": ["Encrypted vault with autofill", "Password generator and strength report", "Breach alerts for saved logins", "Secure sharing and emergency access"],
  "demovault-disk-encryption": ["Full-disk encryption with pre-boot authentication", "Encrypted removable drives", "Recovery key management", "Centralised policy options"],
  "democode-developer-studio": ["Smart completion for 20+ languages", "Integrated debugger and profiler", "Remote development over secure shell", "Built-in version control tools"],
  "democode-database-client": ["Connects to major relational databases", "Visual query builder and profiler", "Schema comparison and migration scripts", "Export to CSV, JSON and SQL"],
  "democloud-backup": ["Continuous file backup with version history", "Full disk imaging and restore", "Client-side encryption", "2 TB of cloud storage included"],
  "democloud-team-drive": ["Shared storage for up to ten users", "Folder-level permissions", "Audit log and retention settings", "Single sign-on ready"],
  "demopixel-photo-studio": ["Layers, masks and adjustment layers", "RAW development with lens profiles", "Healing and clone tools", "Batch export and watermarking"],
  "demopixel-vector-studio": ["Unlimited artboards", "Pen, shape-builder and path tools", "Spot-colour and CMYK colour management", "SVG, PDF and EPS export"],
  "demopixel-video-studio": ["Unlimited video and audio tracks", "Colour grading with LUT support", "Titles and transitions", "Hardware-accelerated 4K export"],
  "demoforge-system-optimizer": ["One-click clean-up of temporary files", "Start-up manager with impact ratings", "Driver age report", "Scheduled maintenance"],
  "demoforge-disk-cleaner": ["Duplicate finder with byte-level comparison", "Visual disk-usage map", "Safe delete with undo window", "Large-file report"],
  "demoworks-accounting": ["Invoicing with recurring schedules", "Bank-feed import and reconciliation", "VAT return preparation", "Multi-currency support"],
  "demoworks-project-planner": ["Gantt and board views", "Resource and workload planning", "Time tracking", "Milestones and dependencies"],
  "demoworks-crm-essentials": ["Visual sales pipeline", "Email logging and templates", "Contact timeline and notes", "Sales forecast reports"],
};

export const categoryDetails: Record<string, { included: string[]; requirements: string[] }> = {
  productivity: {
    included: ["Licence key for the stated devices and users", "Installer download link", "Quick-start guide"],
    requirements: ["64-bit desktop operating system, current or previous major release", "4 GB RAM (8 GB recommended)", "3 GB free disk space"],
  },
  security: {
    included: ["Licence key for the stated devices", "Installers for desktop and mobile platforms", "Setup and activation guide"],
    requirements: ["Supported desktop and mobile operating systems", "2 GB RAM", "1.5 GB free disk space and an internet connection for updates"],
  },
  "developer-tools": {
    included: ["Licence key for the stated devices", "Installer download link", "Keyboard shortcut reference"],
    requirements: ["64-bit desktop operating system", "8 GB RAM (16 GB recommended)", "4 GB free disk space; SSD recommended"],
  },
  "backup-storage": {
    included: ["Licence key and account activation", "Desktop agent installer", "Restore checklist"],
    requirements: ["64-bit desktop operating system", "2 GB RAM", "Broadband internet connection for cloud features"],
  },
  "design-creative": {
    included: ["Licence key for the stated devices", "Installer download link", "Starter pack of presets and templates"],
    requirements: ["64-bit desktop operating system", "8 GB RAM (16 GB recommended for large files)", "Graphics hardware with current drivers, 6 GB free disk space"],
  },
  utilities: {
    included: ["Licence key for the stated devices", "Installer download link", "Setup guide"],
    requirements: ["64-bit desktop operating system", "2 GB RAM", "500 MB free disk space"],
  },
  business: {
    included: ["Licence key for the stated users", "Onboarding guide", "Template library"],
    requirements: ["Any current browser, or the desktop client on a supported system", "4 GB RAM for the desktop client", "Stable internet connection"],
  },
  education: {
    included: ["Licence key for the stated devices", "Installer download link", "Offline content packs"],
    requirements: ["Desktop operating system, current or previous major release", "4 GB RAM", "2 GB free disk space"],
  },
};
