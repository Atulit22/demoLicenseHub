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

const OS = "/products?category=operating-systems";
const WINDOWS = "/products?category=windows";
const PRODUCTIVITY = "/products?category=productivity";

export const PRIMARY_NAVIGATION: NavItemConfig[] = [
  {
    slug: "windows",
    label: "Windows",
    // Category pills link to the category's subcategories (see scripts/catalogue/reference/windows.ts).
    categoryLinks: [
      { label: "Windows 11", href: `${WINDOWS}&subcategory=windows-11` },
      { label: "Windows 10", href: `${WINDOWS}&subcategory=windows-10` },
      { label: "Windows 8", href: `${WINDOWS}&subcategory=windows-8` },
      { label: "Windows 7", href: `${WINDOWS}&subcategory=windows-7` },
    ],
    sections: [
      {
        items: [
          { label: "Windows 11 Professional", slug: "windows-11-pro" },
          { label: "Windows 11 Home", slug: "windows-11-home" },
          { label: "Windows 10 Professional", slug: "windows-10-pro" },
          { label: "Windows 10 Home", slug: "windows-10-home" },
          { label: "Windows 8.1 Professional", slug: "windows-8-1-pro" },
        ],
      },
    ],
    promo: { slug: "windows-11-pro" },
    viewAll: WINDOWS,
  },
  {
    slug: "office",
    label: "Office",
    categoryLinks: [
      { label: "Microsoft Office 2024" },
      { label: "Microsoft Office 2021" },
      { label: "Microsoft Office 2019" },
      { label: "Microsoft Office 2016" },
      { label: "Office for Mac" },
      { label: "Microsoft Office App" },
    ],
    sections: [
      {
        title: "Best sellers for Windows",
        items: [
          { label: "Office 2024 Home & Business", slug: "office-home-and-business-2024" },
          { label: "Office 2024 Home", slug: "office-home-2024" },
          { label: "Office 2024 Professional Plus" },
          { label: "Office 2021 Professional Plus" },
        ],
      },
      { title: "Best sellers for Mac", items: [{ label: "Office 2024 Home for Mac" }, { label: "Office 2024 Home and Business for Mac" }] },
      { title: "Office App", items: [{ label: "Microsoft Excel" }, { label: "Microsoft Word" }, { label: "Microsoft Access" }, { label: "Microsoft Outlook" }] },
    ],
    viewAll: `${PRODUCTIVITY}&subcategory=office-apps`,
  },
  {
    slug: "microsoft-365",
    label: "Microsoft 365",
    categoryLinks: [{ label: "Microsoft 365 Business", href: `${PRODUCTIVITY}&subcategory=microsoft-365` }],
    sections: [
      {
        items: [
          { label: "Microsoft 365 Personal" },
          { label: "Microsoft 365 Family", slug: "microsoft-365-family" },
          { label: "Microsoft 365 Business Standard" },
          { label: "Microsoft 365 Business Premium CSP" },
          { label: "Microsoft 365 Business Premium" },
          { label: "Microsoft 365 Apps for Enterprise CSP" },
          { label: "Microsoft 365 Apps for Business CSP" },
        ],
      },
    ],
    viewAll: `${PRODUCTIVITY}&subcategory=microsoft-365`,
  },
  {
    slug: "antivirus",
    label: "Antivirus",
    categoryLinks: [{ label: "AVAST" }, { label: "Bitdefender" }, { label: "ESET" }, { label: "Kaspersky" }, { label: "McAfee" }, { label: "Norton" }],
    sections: [
      {
        items: [
          { label: "McAfee Total Protection" },
          { label: "McAfee Antivirus Plus" },
          { label: "Kaspersky Plus" },
          { label: "Kaspersky Premium" },
          { label: "Kaspersky Standard" },
          { label: "Norton 360 Standard" },
          { label: "Avast Ultimate" },
          { label: "Bitdefender Total Security" },
          { label: "AVG Ultimate" },
        ],
      },
      { title: "Business Antivirus", items: [{ label: "ESET Small Business Security" }, { label: "Kaspersky Small Office Security" }, { label: "Bitdefender GravityZone" }] },
    ],
    viewAll: "/products?q=antivirus",
  },
  {
    slug: "vpn",
    label: "VPN",
    categoryLinks: [{ label: "VPN for MOBILE" }, { label: "VPN for PC" }, { label: "VPN for MAC" }],
    sections: [{ items: [{ label: "HMA VPN" }, { label: "NordVPN" }, { label: "CyberGhost VPN" }, { label: "Surfshark Starter" }] }],
    viewAll: "/products?q=vpn",
  },
  {
    slug: "server",
    label: "Server",
    categoryLinks: [{ label: "Server 2025" }, { label: "Server 2022" }, { label: "Server 2019" }, { label: "Server CAL" }, { label: "Server RDS CAL" }, { label: "SQL Server" }],
    sections: [
      {
        title: "Windows Server",
        items: [{ label: "Windows Server 2025 Standard", slug: "windows-server-2025-standard" }, { label: "Windows Server 2022 Standard" }, { label: "Windows Server 2022 Datacenter" }],
      },
      { title: "SQL Server", items: [{ label: "SQL Server 2025 Standard" }, { label: "SQL Server 2022 Standard" }, { label: "SQL Server 2019 Standard" }] },
      {
        title: "Server CAL",
        items: [{ label: "Server 2025 RDS Device CAL" }, { label: "Server 2025 RDS User CAL" }, { label: "Server 2022 RDS Device CAL" }, { label: "Server 2022 RDS User CAL" }],
      },
    ],
    viewAll: `${OS}&subcategory=windows-server`,
  },
  {
    slug: "cad",
    label: "CAD",
    categoryLinks: [{ label: "Ashampoo" }, { label: "Rhino 3D" }, { label: "ZWCAD" }],
    sections: [
      {
        items: [
          { label: "Rhino 8.0 Commercial" },
          { label: "ZWCAD Professional" },
          { label: "ZWCAD Standard" },
          { label: "Ashampoo 3D CAD Professional 14" },
          { label: "Ashampoo Home Design 11" },
          { label: "Ashampoo 3D CAD Architecture 14" },
        ],
      },
    ],
    viewAll: "/products?category=design-engineering&subcategory=cad-drafting",
  },
  {
    slug: "autodesk",
    label: "Autodesk",
    categoryLinks: [{ label: "Autodesk Personal" }, { label: "Autodesk Commercial" }],
    sections: [
      {
        title: "Autodesk Personal",
        items: [
          { label: "AutoCAD for Windows", slug: "autodesk-autocad-annual" },
          { label: "AutoCAD LT for Windows", slug: "autodesk-autocad-lt" },
          { label: "Revit for Windows", slug: "autodesk-revit" },
          { label: "AutoCAD for Mac" },
          { label: "AutoCAD LT for Mac" },
        ],
      },
      { title: "Autodesk Commercial", items: [{ label: "AutoCAD Commercial" }, { label: "AutoCAD LT Commercial" }, { label: "Autodesk Revit Commercial" }] },
    ],
    viewAll: "/products?publisher=autodesk",
  },
  {
    slug: "utility",
    label: "Utility",
    categoryLinks: [{ label: "Data Management" }, { label: "Disk Drive Cleaner" }, { label: "PDF Converter" }, { label: "Screen recorder" }],
    sections: [
      {
        items: [
          { label: "Spotify Premium" },
          { label: "Crunchyroll Mega Fan" },
          { label: "Adobe Creative Cloud Pro Individual All Apps 12 months – Europe only | Genuine Adobe licence", slug: "adobe-creative-cloud-pro" },
          { label: "Canva Pro" },
          { label: "Nitro PDF 10" },
          { label: "QuickBooks Enterprise Solutions 24.0" },
          { label: "CCleaner Professional for PC" },
          { label: "EaseUS Data Recovery" },
          { label: "AWZ Screen Recorder Pro for PC" },
          { label: "AOMEI Partition Assistant Professional" },
        ],
      },
    ],
    viewAll: "/products?q=utility",
  },
  {
    slug: "bundles",
    label: "Bundles",
    categoryLinks: [{ label: "For Families" }, { label: "For Remote Work" }, { label: "For Creators" }, { label: "For Gamers" }, { label: "For SMBs & Startups" }, { label: "For Students" }],
    sections: [
      {
        items: [
          { label: "Office 2024 Pro Plus + McAfee Total Protection" },
          { label: "Windows 11 Pro + Office 2024 Pro Plus + Nitro PDF" },
          { label: "Office 2016 Professional + McAfee Total Protection" },
          { label: "Windows 11 Pro + Office 2021 Pro Plus" },
          { label: "Windows 11 Home + Kaspersky Plus" },
        ],
      },
    ],
    viewAll: "/products?category=developer-tools&subcategory=bundles",
  },
];
