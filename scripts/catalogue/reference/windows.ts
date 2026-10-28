// Windows reference catalogue: category, subcategories and products. This is the TEMPLATE for every other
// top-level category (Office, Microsoft 365, Antivirus, VPN, Server, CAD, Autodesk, Utility, Bundles):
// a module exporting { category, specs } that scripts/build-reference-catalogue.ts merges. Nothing else
// changes: the repository, filters, navigation and product pages are all data-driven.
//
// What is and is not recorded here
//   - Product IDENTITIES (which editions, upgrades and bundles exist) follow the public Windows listing of
//     a third-party software-key store, kept as a structural reference only (see REFERENCE_* below). The
//     store's titles, prices, stock, reviews, images and marketing wording are NOT reproduced.
//   - Descriptions are original wording. Requirements are the minimums Microsoft publishes for each version.
//   - Everything unknown stays unknown: no SKU, price, stock, region, supplier, activation method, devices or
//     licence type unless the product's identity states it ("lifetime" => perpetual).
//   - Every record is a reference product (availability "unknown", no price): it cannot be ordered.

import type { Category, FieldProvenance, Product } from "../../../src/types/catalogue.ts";
import { type Spec } from "./spec.ts";

export const REFERENCE_INDEX = "https://mrkeyshop.com/en/11-operating-systems-windows-microsoft";
export const REFERENCE_WINDOWS_11 = "https://mrkeyshop.com/en/29-windows-11-operating-system";
export const REFERENCE_WINDOWS_10 = "https://mrkeyshop.com/en/19-windows-10";
export const REFERENCE_WINDOWS_7 = "https://mrkeyshop.com/en/18-windows-7";
const MICROSOFT_WIN11_SPECS = "https://www.microsoft.com/en-us/windows/windows-11-specifications";

export const windowsCategory: Category = {
  slug: "windows",
  name: "Windows",
  description: "Windows 11, Windows 10, Windows 8 and Windows 7 editions, upgrades and Windows bundles.",
  subcategories: [
    { slug: "windows-11", name: "Windows 11" },
    { slug: "windows-10", name: "Windows 10" },
    { slug: "windows-8", name: "Windows 8" },
    { slug: "windows-7", name: "Windows 7" },
  ],
};

// Identity: the reference store's public listing says WHICH products exist. Requirements: Microsoft's own pages,
// recorded per group in `provenance` (see FieldProvenance). Both are information, never a supplier or price source.
const BASE = { publisher: "microsoft", category: "windows", platforms: ["Windows"], sourceName: "Reference catalogue listing (product identity only)" };
const CHECKED = "2026-10-27";
const PROV_11: FieldProvenance = { source: "Microsoft: Windows 11 specifications", url: MICROSOFT_WIN11_SPECS, verified: false, checkedAt: null, note: "Carried over from the project's first reference catalogue; not re-checked against the page in this phase." };
const PROV_10: FieldProvenance = { source: "Microsoft Support: Windows 10 system requirements", url: "https://support.microsoft.com/en-us/windows/windows-10-system-requirements-6d4e9a79-66bf-7950-467c-795cf0386715", verified: true, checkedAt: CHECKED, note: "All five lines match the page. Applies to the Windows 10 component of a bundle." };
const PROV_7: FieldProvenance = { source: "Microsoft Support: Windows 7 system requirements", url: "https://products.support.services.microsoft.com/en-us/windows/windows-7-system-requirements-df0900f2-3513-a851-13e7-0d50bc24e15f", verified: true, checkedAt: CHECKED, note: "Processor, RAM and disk match the page. The graphics requirement is omitted because the page could not be read in full." };
const W11 = { ...BASE, subcategory: "windows-11", sourceUrl: REFERENCE_WINDOWS_11, requirementsSource: PROV_11 };
const W10 = { ...BASE, subcategory: "windows-10", sourceUrl: REFERENCE_WINDOWS_10, requirementsSource: PROV_10 };
const W7 = { ...BASE, subcategory: "windows-7", sourceUrl: REFERENCE_WINDOWS_7, requirementsSource: PROV_7 };

const REQ_11: Product["requirements"] = {
  general: ["Upgrading from Windows 10 requires version 2004 or later."],
  minimum: ["1 GHz or faster 64-bit processor with at least two cores", "4 GB RAM", "64 GB or larger storage", "UEFI firmware with Secure Boot", "TPM 2.0", "DirectX 12 compatible graphics with a WDDM 2.0 driver", "Display larger than 9 inches, 720p or higher"],
  recommended: [],
};
// Windows 10, from Microsoft's page (PROV_10): one disk figure, 32 GB, for both architectures.
const REQ_10: Product["requirements"] = {
  general: [],
  minimum: ["1 GHz or faster processor or SoC", "1 GB RAM (32-bit) or 2 GB RAM (64-bit)", "32 GB or larger hard disk", "DirectX 9 or later with a WDDM 1.0 driver", "800 x 600 display"],
  recommended: [],
};
// Windows 7 (PROV_7).
const REQ_7: Product["requirements"] = { general: [], minimum: ["1 GHz or faster 32-bit or 64-bit processor", "1 GB RAM (32-bit) or 2 GB RAM (64-bit)", "16 GB (32-bit) or 20 GB (64-bit) available disk space"], recommended: [] };
const NOT_CONFIRMED = "Licence terms, eligibility and delivery have not been confirmed for LicenseHub.";
const EOL_10 = "Microsoft's support for Windows 10 ended on 14 October 2025; check Microsoft's lifecycle page for the current position.";
const BUNDLE_NOTE = "Bundles combine software from more than one publisher; the publisher shown is the publisher of the Windows component.";

export const windowsSpecs: Spec[] = [
  // ---------- Windows 11 ----------
  {
    ...W11, sourceUrl: MICROSOFT_WIN11_SPECS, sourceName: "Microsoft product pages",
    id: "ms-windows-11-home", slug: "windows-11-home", name: "Windows 11 Home", edition: "Home", variantLabel: "Lifetime licence",
    licenceType: "perpetual", devices: 1, users: 1,
    short: "Windows 11 for home PCs, licensed for one device.",
    description: "Windows 11 Home is the consumer edition of Microsoft's desktop operating system. It covers everyday computing, with the new Start menu, snap layouts, virtual desktops and built-in security such as Windows Hello and Device Encryption where the hardware supports them. Business management features such as domain join are in Pro.",
    features: ["Redesigned Start menu and taskbar", "Snap layouts and virtual desktops", "Windows Hello sign-in on supported hardware", "Device encryption on supported hardware", "Microsoft Defender security built in"],
    requirements: REQ_11, related: ["ms-windows-11-pro", "ms-windows-10-home"], upgrades: ["ms-windows-11-pro-upgrade"], bundles: [],
  },
  {
    ...W11, sourceUrl: MICROSOFT_WIN11_SPECS, sourceName: "Microsoft product pages",
    id: "ms-windows-11-pro", slug: "windows-11-pro", name: "Windows 11 Pro", edition: "Pro", architecture: "64-bit", variantLabel: "64-bit · lifetime licence",
    licenceType: "perpetual", devices: 1, users: 1, featured: true,
    short: "Windows 11 for professional and small-business PCs, licensed for one device.",
    description: "Windows 11 Pro adds management and security features on top of Windows 11 Home, including BitLocker drive encryption, domain and Microsoft Entra join, Group Policy, Remote Desktop host and Hyper-V virtualisation. It suits home offices, small businesses and anyone who needs to manage a PC in a work environment.",
    features: ["Everything in Windows 11 Home", "BitLocker drive encryption", "Domain and Microsoft Entra join", "Group Policy and Remote Desktop host", "Hyper-V virtualisation"],
    requirements: REQ_11, related: ["ms-windows-11-home", "ms-windows-11-enterprise", "ms-windows-10-pro"],
    bundles: ["ms-bundle-win11-pro-office-2021-pro-plus", "ms-bundle-win11-pro-avast-premium-security"], upgrades: [],
  },
  {
    ...W11, id: "ms-windows-11-pro-multidevice", familyId: "ms-windows-11-pro", slug: "windows-11-pro-multidevice", name: "Windows 11 Pro", edition: "Pro", variantLabel: "Multidevice · lifetime licence",
    licenceType: "perpetual",
    short: "Windows 11 Pro licence listed as a multidevice licence.",
    description: `The multidevice variant of Windows 11 Pro. The number of devices it covers is not stated in the reference listing and has not been confirmed. ${NOT_CONFIRMED}`,
    features: ["Windows 11 Pro edition", "Listed as a multidevice licence"],
    requirements: REQ_11, related: ["ms-windows-11-pro", "ms-windows-11-home"],
  },
  {
    ...W11, id: "ms-windows-11-pro-upgrade", slug: "windows-11-pro-upgrade", name: "Upgrade to Windows 11 Pro", edition: "Pro", kind: "upgrade", variantLabel: "Upgrade licence",
    short: "Licence that upgrades an existing Windows 11 installation to the Pro edition.",
    description: `An upgrade licence for a PC that already runs a lower edition of Windows 11, moving it to Windows 11 Pro. It is not a full operating-system licence. ${NOT_CONFIRMED}`,
    features: ["Moves an existing Windows 11 installation to Pro", "Gains the Pro management and security features"],
    requirements: REQ_11, related: ["ms-windows-11-pro", "ms-windows-11-home"],
  },
  {
    ...W11, id: "ms-windows-11-enterprise", slug: "windows-11-enterprise", name: "Windows 11 Enterprise", edition: "Enterprise", architecture: "64-bit", variantLabel: "64-bit",
    short: "Windows 11 for organisations that need advanced security and device management.",
    description: `Windows 11 Enterprise is the edition for organisations, with the Pro features plus additional security, management and virtualisation capabilities. Enterprise licensing is normally governed by Microsoft volume-licensing terms. ${NOT_CONFIRMED}`,
    features: ["Everything in Windows 11 Pro", "Additional security and management capabilities", "Aimed at managed business fleets"],
    requirements: REQ_11, related: ["ms-windows-11-pro", "ms-windows-10-pro"],
  },
  {
    ...W11, id: "ms-bundle-win11-pro-office-2021-pro-plus", slug: "windows-11-pro-office-2021-pro-plus-bundle", name: "Windows 11 Pro + Office 2021 Professional Plus", edition: "Pro", kind: "bundle", variantLabel: "Bundle",
    short: "Bundle of a Windows 11 Pro licence and an Office 2021 Professional Plus licence.",
    description: `A bundle pairing Windows 11 Pro with Office 2021 Professional Plus. ${BUNDLE_NOTE} ${NOT_CONFIRMED}`,
    features: ["Operating system and office suite in one listing"],
    included: ["Windows 11 Pro licence", "Office 2021 Professional Plus licence"],
    requirements: REQ_11, related: ["ms-windows-11-pro", "ms-bundle-win11-pro-avast-premium-security"],
  },
  {
    ...W11, id: "ms-bundle-win11-pro-avast-premium-security", slug: "windows-11-pro-avast-premium-security-bundle", name: "Windows 11 Pro + Avast Premium Security", edition: "Pro", kind: "bundle", variantLabel: "Bundle",
    short: "Bundle of a Windows 11 Pro licence and Avast Premium Security.",
    description: `A bundle pairing Windows 11 Pro with the Avast Premium Security antivirus product. The security product's term and device count are not stated in the reference listing. ${BUNDLE_NOTE} ${NOT_CONFIRMED}`,
    features: ["Operating system and security software in one listing"],
    included: ["Windows 11 Pro licence", "Avast Premium Security"],
    requirements: REQ_11, related: ["ms-windows-11-pro", "ms-bundle-win11-pro-office-2021-pro-plus"],
  },

  // ---------- Windows 10 ----------
  {
    ...W10, id: "ms-windows-10-pro", slug: "windows-10-pro", name: "Windows 10 Pro", edition: "Pro", architecture: "32-bit / 64-bit", variantLabel: "32/64-bit",
    short: "Windows 10 for professional and small-business PCs; 32-bit and 64-bit media.",
    description: `Windows 10 Pro adds business features such as BitLocker, domain join, Group Policy and Remote Desktop host to Windows 10 Home. The listing covers both 32-bit and 64-bit versions. ${EOL_10} ${NOT_CONFIRMED}`,
    features: ["BitLocker drive encryption", "Domain join and Group Policy", "Remote Desktop host", "Hyper-V virtualisation"],
    requirements: REQ_10,
    related: ["ms-windows-10-home", "ms-windows-11-pro", "ms-windows-8-1-pro"],
    bundles: ["ms-bundle-win10-pro-office-2019-pro-plus"], upgrades: [],
  },
  {
    ...W10, id: "ms-windows-10-home", slug: "windows-10-home", name: "Windows 10 Home", edition: "Home", architecture: "64-bit", variantLabel: "64-bit · lifetime ESD licence",
    licenceType: "perpetual",
    short: "Windows 10 for home PCs, 64-bit, delivered electronically.",
    description: `Windows 10 Home is the consumer edition of Windows 10. This listing is the 64-bit electronic-software-delivery (ESD) licence. ${EOL_10} ${NOT_CONFIRMED}`,
    features: ["Start menu and Microsoft Edge", "Windows Hello on supported hardware", "Microsoft Defender security built in"],
    requirements: REQ_10,
    related: ["ms-windows-10-pro", "ms-windows-11-home"], upgrades: ["ms-windows-10-pro-upgrade"],
    bundles: ["ms-bundle-win10-home-mcafee-total-protection", "ms-bundle-office-2016-pro-win10-home-mcafee"],
  },
  {
    ...W10, id: "ms-windows-10-pro-upgrade", slug: "windows-10-pro-upgrade", name: "Upgrade to Windows 10 Pro", edition: "Pro", kind: "upgrade", variantLabel: "Upgrade licence",
    short: "Licence that upgrades an existing Windows 10 installation to the Pro edition.",
    description: `An upgrade licence for a PC that already runs a lower edition of Windows 10, moving it to Windows 10 Pro. It is not a full operating-system licence. ${EOL_10} ${NOT_CONFIRMED}`,
    features: ["Moves an existing Windows 10 installation to Pro"],
    requirements: REQ_10, related: ["ms-windows-10-pro", "ms-windows-10-home"],
  },
  {
    ...W10, id: "ms-bundle-win10-pro-office-2019-pro-plus", slug: "windows-10-pro-office-2019-pro-plus-bundle", name: "Windows 10 Pro + Office 2019 Professional Plus", edition: "Pro", kind: "bundle", variantLabel: "Bundle",
    short: "Bundle of a Windows 10 Pro licence and an Office 2019 Professional Plus licence.",
    description: `A bundle pairing Windows 10 Pro with Office 2019 Professional Plus. ${BUNDLE_NOTE} ${NOT_CONFIRMED}`,
    features: ["Operating system and office suite in one listing"],
    included: ["Windows 10 Pro licence", "Office 2019 Professional Plus licence"],
    requirements: REQ_10, related: ["ms-windows-10-pro", "ms-bundle-win10-home-mcafee-total-protection"],
  },
  {
    ...W10, id: "ms-bundle-win10-home-mcafee-total-protection", slug: "windows-10-home-mcafee-total-protection-bundle", name: "Windows 10 Home + McAfee Total Protection", edition: "Home", kind: "bundle", variantLabel: "Bundle · 1 device / 1 year (security)",
    short: "Bundle of a Windows 10 Home licence and McAfee Total Protection for 1 device for 1 year.",
    description: `A bundle pairing Windows 10 Home with McAfee Total Protection for one device and one year. The one-device, one-year term applies to the security product. ${BUNDLE_NOTE} ${NOT_CONFIRMED}`,
    features: ["Operating system and security software in one listing"],
    included: ["Windows 10 Home licence", "McAfee Total Protection, 1 device, 1 year"],
    requirements: REQ_10, related: ["ms-windows-10-home", "ms-bundle-office-2016-pro-win10-home-mcafee"],
  },
  {
    ...W10, id: "ms-bundle-office-2016-pro-win10-home-mcafee", slug: "office-2016-professional-windows-10-home-mcafee-total-protection-bundle", name: "Office 2016 Professional + Windows 10 Home + McAfee Total Protection", edition: "Home", kind: "bundle", variantLabel: "Bundle",
    short: "Bundle of Office 2016 Professional, Windows 10 Home and McAfee Total Protection.",
    description: `A three-part bundle: Office 2016 Professional, Windows 10 Home and McAfee Total Protection. The security product's term and device count are not stated in the reference listing. ${BUNDLE_NOTE} ${NOT_CONFIRMED}`,
    features: ["Office suite, operating system and security software in one listing"],
    included: ["Office 2016 Professional licence", "Windows 10 Home licence", "McAfee Total Protection"],
    requirements: REQ_10, related: ["ms-windows-10-home", "ms-bundle-win10-home-mcafee-total-protection"],
  },
  {
    ...W10, requirementsSource: undefined, id: "ms-windows-10-iot-enterprise", slug: "windows-10-iot-enterprise", name: "Windows 10 IoT Enterprise", edition: "IoT Enterprise", variantLabel: "Lifetime licence",
    licenceType: "perpetual",
    short: "Windows 10 edition for embedded and fixed-function devices.",
    description: `Windows 10 IoT Enterprise is the Windows 10 edition built for embedded, fixed-function and specialised devices rather than general-purpose PCs. Its support and servicing terms differ from Windows 10 Home and Pro; consult Microsoft's lifecycle page. ${NOT_CONFIRMED}`,
    features: ["Aimed at embedded and fixed-function devices", "Based on Windows 10 Enterprise"],
    related: ["ms-windows-10-pro", "ms-windows-11-enterprise"],
  },

  // ---------- Windows 8 ----------
  {
    ...BASE, subcategory: "windows-8", sourceUrl: REFERENCE_INDEX,
    id: "ms-windows-8-1-pro", slug: "windows-8-1-pro", name: "Windows 8.1 Pro", edition: "Pro", architecture: "32-bit / 64-bit", variantLabel: "32/64-bit",
    short: "Windows 8.1 for professional use; 32-bit and 64-bit media.",
    description: `Windows 8.1 Pro adds BitLocker, domain join and Remote Desktop host to Windows 8.1. The listing covers both 32-bit and 64-bit versions. Microsoft ended support for Windows 8.1 on 10 January 2023. ${NOT_CONFIRMED}`,
    features: ["BitLocker drive encryption", "Domain join", "Remote Desktop host", "Hyper-V client virtualisation"],
    related: ["ms-windows-10-pro", "ms-windows-7-pro"],
  },

  // ---------- Windows 7 ----------
  {
    ...W7, id: "ms-windows-7-pro", slug: "windows-7-pro", name: "Windows 7 Professional", edition: "Pro", architecture: "32-bit / 64-bit", variantLabel: "32/64-bit",
    short: "Windows 7 Professional; 32-bit and 64-bit media.",
    description: `Windows 7 Professional adds domain join, Remote Desktop host and backup features to Windows 7 Home Premium. The listing covers both 32-bit and 64-bit versions. Microsoft ended support for Windows 7 on 14 January 2020. ${NOT_CONFIRMED}`,
    features: ["Domain join", "Remote Desktop host", "Windows XP Mode (separate download)"],
    requirements: REQ_7, related: ["ms-windows-7-home-premium", "ms-windows-7-ultimate", "ms-windows-8-1-pro"],
  },
  {
    ...W7, id: "ms-windows-7-home-premium", slug: "windows-7-home-premium", name: "Windows 7 Home Premium", edition: "Home Premium", architecture: "32-bit / 64-bit", variantLabel: "32/64-bit",
    short: "Windows 7 Home Premium; 32-bit and 64-bit media.",
    description: `Windows 7 Home Premium is the mainstream consumer edition of Windows 7, with Aero, media features and home networking. The listing covers both 32-bit and 64-bit versions. Microsoft ended support for Windows 7 on 14 January 2020. ${NOT_CONFIRMED}`,
    features: ["Aero desktop experience", "Windows Media Center", "HomeGroup home networking"],
    requirements: REQ_7, related: ["ms-windows-7-pro", "ms-windows-7-ultimate"],
  },
  {
    ...W7, id: "ms-windows-7-ultimate", slug: "windows-7-ultimate", name: "Windows 7 Ultimate", edition: "Ultimate", architecture: "32-bit / 64-bit", variantLabel: "32/64-bit",
    short: "Windows 7 Ultimate; 32-bit and 64-bit media.",
    description: `Windows 7 Ultimate is the most complete edition of Windows 7, combining the Professional features with BitLocker and language packs. The listing covers both 32-bit and 64-bit versions. Microsoft ended support for Windows 7 on 14 January 2020. ${NOT_CONFIRMED}`,
    features: ["Everything in Windows 7 Professional", "BitLocker drive encryption", "Multilingual user interface"],
    requirements: REQ_7, related: ["ms-windows-7-pro", "ms-windows-7-home-premium"],
  },
];
