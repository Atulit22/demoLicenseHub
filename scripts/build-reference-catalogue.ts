// Builds data/catalogue/approved/*.json: the publisher-reference catalogue the storefront serves until
// LicenseHub's authorised supplier catalogue is imported (see data/catalogue/README.md).
//
// What this data is, and is not:
//   - Real products from real publishers. Names, platforms and licence concepts follow what each publisher
//     publishes; descriptions are original wording, not copied.
//   - NOT a LicenseHub offer. Nothing here is marked purchasable (availability is "unknown"), and no price
//     is set: publisher price pages could not be read reliably, and a price is never guessed.
//   - Every field that could not be established stays null / empty (SKUs, region, term, requirements).
//
// Run: npm run catalogue:reference   (then `npm run catalogue:validate -- data/catalogue/approved`)

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInMemoryRepository } from "../src/lib/catalogue/repository.ts";
import type { Category, CatalogueData, ProductRelations, Publisher } from "../src/types/catalogue.ts";
import { build, type Spec } from "./catalogue/reference/spec.ts";
import { windowsCategory, windowsSpecs } from "./catalogue/reference/windows.ts";

const OUT = join(process.cwd(), "data", "catalogue", "approved");

// ---------- publishers and categories ----------

const publishers: Publisher[] = [
  { slug: "microsoft", name: "Microsoft", description: "Windows, Microsoft 365 and Office, and Windows Server." },
  { slug: "adobe", name: "Adobe", description: "Creative Cloud applications, Photoshop, Lightroom and Acrobat." },
  { slug: "autodesk", name: "Autodesk", description: "Design and engineering software, including AutoCAD, Revit, Maya and Fusion." },
  { slug: "jetbrains", name: "JetBrains", description: "Developer tools, including IntelliJ IDEA, PyCharm, WebStorm, Rider and GoLand." },
];

const categories: Category[] = [
  windowsCategory,
  { slug: "operating-systems", name: "Operating Systems", description: "Desktop and server operating systems.", subcategories: [{ slug: "windows-server", name: "Windows Server" }] },
  { slug: "productivity", name: "Productivity", description: "Office applications and cloud productivity suites.", subcategories: [{ slug: "microsoft-365", name: "Microsoft 365" }, { slug: "office-apps", name: "Office apps" }] },
  { slug: "design-creative", name: "Creative", description: "Photo, graphics, video and document tools.", subcategories: [{ slug: "photo-imaging", name: "Photo & imaging" }, { slug: "graphics-layout", name: "Graphics & layout" }, { slug: "video-motion", name: "Video & motion" }, { slug: "pdf-documents", name: "PDF & documents" }, { slug: "creative-suites", name: "Creative suites" }] },
  { slug: "design-engineering", name: "Design & Engineering", description: "CAD, building design, product design and 3D animation.", subcategories: [{ slug: "cad-drafting", name: "CAD & drafting" }, { slug: "building-design", name: "Building design" }, { slug: "product-design", name: "Product design" }, { slug: "3d-animation", name: "3D & animation" }] },
  { slug: "developer-tools", name: "Developer Tools", description: "IDEs, database tools and developer bundles.", subcategories: [{ slug: "ides", name: "IDEs" }, { slug: "database-tools", name: "Database tools" }, { slug: "bundles", name: "Bundles" }] },
];

// ---------- Microsoft ----------

const MS = { publisher: "microsoft", sourceName: "Microsoft product pages" };
const M365_PLATFORMS = ["Windows", "macOS", "iOS", "Android"];

const microsoft: Spec[] = [
  {
    ...MS, id: "ms-windows-server-2025-standard", slug: "windows-server-2025-standard", name: "Windows Server 2025 Standard", category: "operating-systems", subcategory: "windows-server",
    platforms: ["Windows Server"], licenceType: "perpetual",
    short: "Server operating system for physical or lightly virtualised environments.",
    description: "Windows Server 2025 Standard is Microsoft's server operating system for file, print, identity and application workloads. It is licensed per physical core, and access by users or devices needs Client Access Licences, which are licensed separately. Datacenter is the edition for heavily virtualised environments.",
    features: ["Active Directory, file and print services", "Hyper-V virtualisation with limited virtual machine rights", "Licensed by physical core", "Client Access Licences sold separately"],
    sourceUrl: "https://www.microsoft.com/en-us/windows-server",
  },
  {
    ...MS, id: "ms-365-personal", slug: "microsoft-365-personal", familyId: "microsoft-365", name: "Microsoft 365 Personal", variantLabel: "Personal · 1 person", category: "productivity", subcategory: "microsoft-365",
    platforms: M365_PLATFORMS, licenceType: "subscription", users: 1, featured: true,
    short: "Microsoft 365 apps and cloud storage for one person.",
    description: "Microsoft 365 Personal is a subscription for one person. It includes the Office applications (Word, Excel, PowerPoint, Outlook), OneDrive cloud storage, and Microsoft's security and AI features as published for the plan. Apps are used on a mix of PCs, Macs, tablets and phones, and stay up to date for as long as the subscription is active.",
    features: ["Word, Excel, PowerPoint and Outlook", "OneDrive cloud storage", "Desktop, web and mobile apps", "Updates included while subscribed"],
    related: ["ms-365-family", "ms-office-home-2024"], sourceUrl: "https://www.microsoft.com/en-us/microsoft-365/personal",
  },
  {
    ...MS, id: "ms-365-family", slug: "microsoft-365-family", familyId: "microsoft-365", name: "Microsoft 365 Family", variantLabel: "Family · up to 6 people", category: "productivity", subcategory: "microsoft-365",
    platforms: M365_PLATFORMS, licenceType: "subscription", users: 6, featured: true,
    short: "Microsoft 365 apps and cloud storage shared by up to six people.",
    description: "Microsoft 365 Family covers the same Office applications and cloud services as Personal for up to six people in one household, each with their own account and storage. The subscription owner can add and remove members.",
    features: ["Word, Excel, PowerPoint and Outlook", "Separate OneDrive storage for each person", "Up to six people", "Desktop, web and mobile apps"],
    related: ["ms-365-personal", "ms-office-home-2024"], sourceUrl: "https://www.microsoft.com/en-us/microsoft-365/family",
  },
  {
    ...MS, id: "ms-365-business-basic", slug: "microsoft-365-business-basic", familyId: "microsoft-365-business", name: "Microsoft 365 Business Basic", variantLabel: "Business Basic", category: "productivity", subcategory: "microsoft-365",
    platforms: ["Web", "Windows", "macOS", "iOS", "Android"], licenceType: "subscription",
    short: "Cloud services and web and mobile Office apps for small and medium businesses.",
    description: "Microsoft 365 Business Basic is a per-user subscription for organisations. It includes Teams, Exchange email, SharePoint and OneDrive, with the Office apps available on the web and mobile but not as desktop installs. The desktop apps are part of Business Standard.",
    features: ["Microsoft Teams and Exchange email", "SharePoint and OneDrive", "Web and mobile Office apps", "Per-user licensing"],
    related: ["ms-365-business-standard"], upgrades: ["ms-365-business-standard"], sourceUrl: "https://www.microsoft.com/en-us/microsoft-365/business",
  },
  {
    ...MS, id: "ms-365-business-standard", slug: "microsoft-365-business-standard", familyId: "microsoft-365-business", name: "Microsoft 365 Business Standard", variantLabel: "Business Standard", category: "productivity", subcategory: "microsoft-365",
    platforms: ["Windows", "macOS", "Web", "iOS", "Android"], licenceType: "subscription",
    short: "Business Basic services plus the desktop Office apps.",
    description: "Microsoft 365 Business Standard adds the installed desktop versions of Word, Excel, PowerPoint and Outlook to the cloud services in Business Basic. It is licensed per user for organisations.",
    features: ["Everything in Business Basic", "Desktop Office apps for Windows and Mac", "Teams, Exchange, SharePoint and OneDrive", "Per-user licensing"],
    related: ["ms-365-business-basic"], sourceUrl: "https://www.microsoft.com/en-us/microsoft-365/business",
  },
  {
    ...MS, id: "ms-365-business-premium", slug: "microsoft-365-business-premium", familyId: "microsoft-365-business", name: "Microsoft 365 Business Premium", variantLabel: "Business Premium", category: "productivity", subcategory: "microsoft-365",
    platforms: ["Windows", "macOS", "Web", "iOS", "Android"], licenceType: "subscription",
    short: "Business Standard plus advanced security and device management.",
    description: "Microsoft 365 Business Premium combines the Business Standard apps and services with identity, threat-protection and device-management tools, such as Microsoft Defender for Business and Intune, for organisations that manage their own devices.",
    features: ["Everything in Business Standard", "Microsoft Defender for Business", "Microsoft Intune device management", "Per-user licensing"],
    related: ["ms-365-business-standard"], sourceUrl: "https://www.microsoft.com/en-us/microsoft-365/business",
  },
  {
    ...MS, id: "ms-office-home-2024", slug: "office-home-2024", name: "Microsoft Office Home 2024", category: "productivity", subcategory: "office-apps",
    platforms: ["Windows", "macOS"], licenceType: "perpetual", devices: 1, users: 1,
    short: "Word, Excel and PowerPoint as a one-time purchase for one PC or Mac.",
    description: "Office Home 2024 is the one-time-purchase edition of the classic Office apps Word, Excel and PowerPoint for a single PC or Mac. It does not receive new features after purchase and does not include a cloud-storage plan. Microsoft 365 is the subscription alternative with continuous updates.",
    features: ["Word, Excel and PowerPoint", "One-time purchase, no subscription", "One PC or Mac", "No feature updates after purchase"],
    related: ["ms-office-home-business-2024", "ms-365-personal"], upgrades: ["ms-office-home-business-2024"], sourceUrl: "https://www.microsoft.com/en-us/microsoft-365/microsoft-office",
  },
  {
    ...MS, id: "ms-office-home-business-2024", slug: "office-home-and-business-2024", name: "Microsoft Office Home & Business 2024", category: "productivity", subcategory: "office-apps",
    platforms: ["Windows", "macOS"], licenceType: "perpetual", devices: 1, users: 1,
    short: "Office Home 2024 plus Outlook, with a licence for business use.",
    description: "Office Home & Business 2024 adds Outlook to Word, Excel and PowerPoint and includes rights to use the software for commercial purposes. It is a one-time purchase for a single PC or Mac.",
    features: ["Word, Excel, PowerPoint and Outlook", "Commercial use rights", "One-time purchase, no subscription", "One PC or Mac"],
    related: ["ms-office-home-2024", "ms-365-business-standard"], sourceUrl: "https://www.microsoft.com/en-us/microsoft-365/microsoft-office",
  },
];

// ---------- Adobe ----------

const AD = { publisher: "adobe", sourceName: "Adobe product pages", platforms: ["Windows", "macOS"], licenceType: "subscription" as const };
const adobe: Spec[] = [
  {
    ...AD, id: "adobe-photoshop", slug: "adobe-photoshop", name: "Adobe Photoshop", category: "design-creative", subcategory: "photo-imaging", featured: true,
    short: "Photo editing, compositing and digital painting.",
    description: "Photoshop is Adobe's image-editing application, used for retouching, compositing, digital painting and preparing images for print and web. It works with layers, masks and adjustment tools, and includes generative AI features that run on Adobe's cloud services.",
    features: ["Layers, masks and adjustment layers", "Retouching and compositing tools", "Generative AI features via Adobe cloud services", "Part of Creative Cloud"],
    related: ["adobe-lightroom", "adobe-illustrator", "adobe-creative-cloud-pro"], sourceUrl: "https://www.adobe.com/products/photoshop.html",
  },
  {
    ...AD, id: "adobe-lightroom", slug: "adobe-lightroom", name: "Adobe Lightroom", category: "design-creative", subcategory: "photo-imaging",
    short: "Photo organising, editing and sharing across desktop, mobile and web.",
    description: "Lightroom is Adobe's photo workflow application for importing, organising and editing photographs, including RAW files. Edits sync across desktop, mobile and web through Adobe's cloud storage, with a separate Lightroom Classic desktop edition available for file-based workflows.",
    features: ["RAW photo editing", "Presets and masking tools", "Cloud sync across devices", "Photo organising and sharing"],
    related: ["adobe-photoshop"], sourceUrl: "https://www.adobe.com/products/photoshop-lightroom.html",
  },
  {
    ...AD, id: "adobe-illustrator", slug: "adobe-illustrator", name: "Adobe Illustrator", category: "design-creative", subcategory: "graphics-layout",
    short: "Vector graphics for logos, icons, illustration and print.",
    description: "Illustrator is Adobe's vector-graphics application. Artwork is built from paths and shapes, so it scales to any size, which suits logos, icons, illustrations and typography for print and screen.",
    features: ["Vector paths, shapes and type", "Artboards for multi-size artwork", "Export for web, print and app design", "Part of Creative Cloud"],
    related: ["adobe-photoshop", "adobe-indesign"], sourceUrl: "https://www.adobe.com/products/illustrator.html",
  },
  {
    ...AD, id: "adobe-indesign", slug: "adobe-indesign", name: "Adobe InDesign", category: "design-creative", subcategory: "graphics-layout",
    short: "Page layout for print and digital publications.",
    description: "InDesign is Adobe's page-layout application for brochures, magazines, books and interactive PDFs. It handles multi-page documents with master pages, styles and precise typographic control.",
    features: ["Multi-page layout with master pages", "Paragraph and character styles", "Interactive PDF and digital publishing export", "Part of Creative Cloud"],
    related: ["adobe-illustrator", "adobe-acrobat-pro"], sourceUrl: "https://www.adobe.com/products/indesign.html",
  },
  {
    ...AD, id: "adobe-premiere-pro", slug: "adobe-premiere-pro", name: "Adobe Premiere Pro", category: "design-creative", subcategory: "video-motion",
    short: "Professional video editing for film, broadcast and online video.",
    description: "Premiere Pro is Adobe's timeline-based video editor. It covers editing, colour correction, audio clean-up and titling, and works closely with After Effects for motion graphics.",
    features: ["Multi-track timeline editing", "Colour and audio tools", "Titles and captions", "Integration with After Effects"],
    related: ["adobe-after-effects"], sourceUrl: "https://www.adobe.com/products/premiere.html",
  },
  {
    ...AD, id: "adobe-after-effects", slug: "adobe-after-effects", name: "Adobe After Effects", category: "design-creative", subcategory: "video-motion",
    short: "Motion graphics and visual effects.",
    description: "After Effects is Adobe's application for motion graphics, compositing and visual effects. It is used to animate titles and graphics and to add effects to footage, often alongside Premiere Pro.",
    features: ["Keyframe animation and motion graphics", "Compositing and visual effects", "Expressions and scripting", "Integration with Premiere Pro"],
    related: ["adobe-premiere-pro"], sourceUrl: "https://www.adobe.com/products/aftereffects.html",
  },
  {
    ...AD, id: "adobe-acrobat-pro", slug: "adobe-acrobat-pro", name: "Adobe Acrobat Pro", category: "design-creative", subcategory: "pdf-documents",
    short: "Create, edit, sign and share PDF documents.",
    description: "Acrobat Pro is Adobe's PDF application. It creates and edits PDFs, combines and organises pages, collects e-signatures and fills forms, and adds AI assistant features for working with document content.",
    features: ["Edit text and images in PDFs", "Combine, split and reorganise pages", "Fill, sign and request signatures", "Create and convert PDFs"],
    related: ["adobe-indesign", "adobe-creative-cloud-pro"], sourceUrl: "https://www.adobe.com/acrobat/acrobat-pro.html",
  },
  {
    ...AD, id: "adobe-creative-cloud-pro", slug: "adobe-creative-cloud-pro", name: "Adobe Creative Cloud Pro", category: "design-creative", subcategory: "creative-suites", featured: true,
    short: "Adobe's full set of creative apps in one subscription.",
    description: "Creative Cloud Pro is the all-apps plan: it bundles Adobe's creative applications, among them Photoshop, Illustrator, InDesign, Premiere Pro, After Effects and Acrobat Pro, with cloud storage and generative AI credits as published for the plan. Adobe also sells individual apps as single-app plans.",
    features: ["Photoshop, Illustrator, InDesign and more", "Premiere Pro and After Effects", "Acrobat Pro", "Cloud storage and fonts included"],
    bundles: ["adobe-photoshop", "adobe-illustrator", "adobe-indesign", "adobe-premiere-pro", "adobe-after-effects", "adobe-acrobat-pro"], related: ["adobe-photoshop", "adobe-lightroom"],
    sourceUrl: "https://www.adobe.com/creativecloud.html",
  },
];

// ---------- Autodesk ----------

const AU = { publisher: "autodesk", sourceName: "Autodesk product pages", licenceType: "subscription" as const };
const autodesk: Spec[] = [
  {
    ...AU, id: "autodesk-autocad-annual", slug: "autodesk-autocad-annual", familyId: "autocad", name: "Autodesk AutoCAD", variantLabel: "Annual subscription", termMonths: 12,
    category: "design-engineering", subcategory: "cad-drafting", platforms: ["Windows", "macOS"], users: 1, featured: true,
    short: "2D and 3D CAD for drafting, design and documentation.",
    description: "AutoCAD is Autodesk's CAD application for 2D drafting and 3D modelling across architecture, engineering and construction. The subscription includes the industry toolsets Autodesk publishes for AutoCAD, such as Architecture, Mechanical and Electrical, plus web and mobile apps.",
    features: ["2D drafting and annotation", "3D modelling and visualisation", "Industry-specific toolsets included", "AutoCAD web and mobile apps"],
    related: ["autodesk-autocad-lt", "autodesk-revit"], sourceUrl: "https://www.autodesk.com/products/autocad/overview",
  },
  {
    ...AU, id: "autodesk-autocad-monthly", slug: "autodesk-autocad-monthly", familyId: "autocad", name: "Autodesk AutoCAD", variantLabel: "Monthly subscription", termMonths: 1,
    category: "design-engineering", subcategory: "cad-drafting", platforms: ["Windows", "macOS"], users: 1,
    short: "2D and 3D CAD for drafting, design and documentation, billed monthly.",
    description: "The same AutoCAD product as the annual subscription, on a month-to-month term. Autodesk publishes monthly and annual terms for AutoCAD; which terms are offered can differ by region and reseller.",
    features: ["2D drafting and annotation", "3D modelling and visualisation", "Industry-specific toolsets included", "AutoCAD web and mobile apps"],
    related: ["autodesk-autocad-lt", "autodesk-revit"], sourceUrl: "https://www.autodesk.com/products/autocad/overview",
  },
  {
    ...AU, id: "autodesk-autocad-lt", slug: "autodesk-autocad-lt", name: "Autodesk AutoCAD LT", category: "design-engineering", subcategory: "cad-drafting", platforms: ["Windows", "macOS"], users: 1,
    short: "2D drafting and documentation without 3D modelling.",
    description: "AutoCAD LT is the 2D-focused edition of AutoCAD. It covers drafting, annotation and documentation, but omits the 3D modelling tools and the industry toolsets that come with full AutoCAD.",
    features: ["2D drafting and documentation", "DWG file compatibility", "Customisable commands and tool palettes", "Lower scope than full AutoCAD"],
    related: ["autodesk-autocad-annual"], upgrades: ["autodesk-autocad-annual"], sourceUrl: "https://www.autodesk.com/products/autocad-lt/overview",
  },
  {
    ...AU, id: "autodesk-revit", slug: "autodesk-revit", name: "Autodesk Revit", category: "design-engineering", subcategory: "building-design", platforms: ["Windows"], users: 1,
    short: "Building information modelling for architecture, engineering and construction.",
    description: "Revit is Autodesk's BIM application. Architects, structural and MEP engineers and contractors model buildings as coordinated, data-rich 3D models, so plans, sections and schedules stay consistent as the design changes.",
    features: ["Parametric building modelling", "Architecture, structure and MEP in one model", "Automatic plans, sections and schedules", "Multi-discipline collaboration"],
    related: ["autodesk-autocad-annual", "autodesk-aec-collection"], sourceUrl: "https://www.autodesk.com/products/revit/overview",
  },
  {
    ...AU, id: "autodesk-aec-collection", slug: "autodesk-architecture-engineering-construction-collection", name: "Autodesk Architecture, Engineering & Construction Collection", category: "design-engineering", subcategory: "building-design", platforms: ["Windows"], users: 1,
    short: "A bundle of Autodesk building and infrastructure tools in one subscription.",
    description: "The AEC Collection groups Autodesk's software for building and infrastructure projects, including Revit, AutoCAD and Civil 3D, under a single subscription. The exact list of included products is set by Autodesk and changes over time.",
    features: ["Revit, AutoCAD and Civil 3D among others", "One subscription for several products", "Covers design, documentation and construction workflows"],
    bundles: ["autodesk-revit", "autodesk-autocad-annual"], related: ["autodesk-revit"], sourceUrl: "https://www.autodesk.com/collections/architecture-engineering-construction/overview",
  },
  {
    ...AU, id: "autodesk-inventor", slug: "autodesk-inventor", name: "Autodesk Inventor", category: "design-engineering", subcategory: "product-design", platforms: ["Windows"], users: 1,
    short: "3D mechanical design, simulation and documentation.",
    description: "Inventor is Autodesk's 3D mechanical CAD application for product design and engineering. It supports parametric part and assembly modelling, simulation and manufacturing documentation.",
    features: ["Parametric part and assembly modelling", "Simulation and analysis", "Drawings and documentation", "Works with AutoCAD DWG files"],
    related: ["autodesk-fusion", "autodesk-autocad-annual"], sourceUrl: "https://www.autodesk.com/products/inventor/overview",
  },
  {
    ...AU, id: "autodesk-fusion", slug: "autodesk-fusion", name: "Autodesk Fusion", category: "design-engineering", subcategory: "product-design", platforms: ["Windows", "macOS"], users: 1,
    short: "Cloud-connected CAD, CAM and simulation for product design.",
    description: "Fusion combines 3D CAD, CAM, simulation and electronics design in a single cloud-connected application for product development and manufacturing. Autodesk also publishes a free personal-use offering with a restricted feature set.",
    features: ["Parametric and freeform 3D modelling", "CAM toolpaths for machining", "Simulation and electronics design", "Cloud collaboration"],
    related: ["autodesk-inventor"], sourceUrl: "https://www.autodesk.com/products/fusion-360/overview",
  },
  {
    ...AU, id: "autodesk-maya", slug: "autodesk-maya", name: "Autodesk Maya", category: "design-engineering", subcategory: "3d-animation", platforms: ["Windows", "macOS", "Linux"], users: 1,
    short: "3D animation, modelling, simulation and rendering.",
    description: "Maya is Autodesk's 3D application for animation, modelling, simulation and rendering, widely used for film, television, games and visual effects.",
    features: ["Character and keyframe animation", "Modelling and sculpting", "Simulation and effects", "Rendering with Arnold"],
    related: ["autodesk-3ds-max"], sourceUrl: "https://www.autodesk.com/products/maya/overview",
  },
  {
    ...AU, id: "autodesk-3ds-max", slug: "autodesk-3ds-max", name: "Autodesk 3ds Max", category: "design-engineering", subcategory: "3d-animation", platforms: ["Windows"], users: 1,
    short: "3D modelling, animation and rendering for games and visualisation.",
    description: "3ds Max is Autodesk's 3D modelling and rendering application, used for game assets, design visualisation and animation.",
    features: ["Polygon and spline modelling", "Animation and rigging", "Rendering with Arnold", "Scripting and plug-in support"],
    related: ["autodesk-maya"], sourceUrl: "https://www.autodesk.com/products/3ds-max/overview",
  },
];

// ---------- JetBrains ----------

const JB = { publisher: "jetbrains", sourceName: "JetBrains product pages", platforms: ["Windows", "macOS", "Linux"], licenceType: "subscription" as const };
const SUB_NOTE = "JetBrains subscriptions include a perpetual fallback licence for the version available when the subscription started, under JetBrains' published terms.";
const ide = (id: string, slug: string, name: string, short: string, description: string, features: string[], url: string, extra: Partial<Spec> = {}): Spec => ({
  ...JB, id, slug, name, category: "developer-tools", subcategory: "ides", short, description: `${description} ${SUB_NOTE}`, features, sourceUrl: url, bundles: [], upgrades: ["jb-all-products-pack"], ...extra,
});
const jetbrains: Spec[] = [
  ide("jb-intellij-idea-ultimate", "intellij-idea-ultimate", "IntelliJ IDEA Ultimate", "Java and Kotlin IDE with web, enterprise and database tooling.",
    "IntelliJ IDEA Ultimate is JetBrains' IDE for JVM development. It adds full support for enterprise frameworks such as Spring and Jakarta EE, web technologies and the built-in database tools to the core Java and Kotlin editing, refactoring and debugging.",
    ["Java and Kotlin editing and refactoring", "Spring and Jakarta EE support", "Built-in database tools", "Integrated debugger, profiler and version control"], "https://www.jetbrains.com/idea/", { featured: true, related: ["jb-pycharm", "jb-webstorm"] }),
  ide("jb-webstorm", "webstorm", "WebStorm", "IDE for JavaScript and TypeScript development.",
    "WebStorm is JetBrains' IDE for JavaScript and TypeScript. It supports React, Angular and Vue, with refactoring, debugging, testing and tooling for Node.js projects built in.",
    ["JavaScript and TypeScript support", "React, Angular and Vue tooling", "Integrated debugger and test runner", "Built-in version control"], "https://www.jetbrains.com/webstorm/", { related: ["jb-phpstorm", "jb-intellij-idea-ultimate"] }),
  ide("jb-pycharm", "pycharm", "PyCharm", "IDE for Python development.",
    "PyCharm is JetBrains' Python IDE, with code completion, inspections, debugging, testing and environment management. Its paid tier adds web-framework, scientific and database tooling; check JetBrains' current plan details for what each licence covers.",
    ["Python editing, completion and refactoring", "Debugger and test runner", "Virtual environment management", "Scientific and database tools in the paid tier"], "https://www.jetbrains.com/pycharm/", { related: ["jb-intellij-idea-ultimate", "jb-datagrip"] }),
  ide("jb-rider", "rider", "JetBrains Rider", ".NET and game-development IDE.",
    "Rider is JetBrains' cross-platform IDE for .NET development, including ASP.NET, Unity and Unreal Engine projects, built on the ReSharper code-analysis engine.",
    ["C#, F# and VB.NET support", "Unity and Unreal Engine tooling", "ReSharper-based code analysis", "Runs on Windows, macOS and Linux"], "https://www.jetbrains.com/rider/", { related: ["jb-all-products-pack"] }),
  ide("jb-goland", "goland", "GoLand", "IDE for Go development.",
    "GoLand is JetBrains' IDE for the Go language, with code completion, refactoring, debugging, testing and built-in tools for working with web services and databases.",
    ["Go editing and refactoring", "Debugger and test runner", "Built-in terminal and version control", "Database tools"], "https://www.jetbrains.com/go/", { related: ["jb-intellij-idea-ultimate"] }),
  ide("jb-clion", "clion", "CLion", "IDE for C and C++ development.",
    "CLion is JetBrains' cross-platform IDE for C and C++, with CMake support, a debugger, code analysis and refactoring, and support for embedded development.",
    ["C and C++ code analysis and refactoring", "CMake project support", "Debugger and profiler integration", "Embedded development tools"], "https://www.jetbrains.com/clion/", { related: ["jb-rustrover"] }),
  ide("jb-phpstorm", "phpstorm", "PhpStorm", "IDE for PHP development.",
    "PhpStorm is JetBrains' IDE for PHP and web development, with support for Laravel and Symfony, front-end languages, debugging with Xdebug and built-in database tools.",
    ["PHP editing and refactoring", "Laravel and Symfony support", "Xdebug integration", "Front-end and database tools"], "https://www.jetbrains.com/phpstorm/", { related: ["jb-webstorm"] }),
  ide("jb-rubymine", "rubymine", "RubyMine", "IDE for Ruby and Rails development.",
    "RubyMine is JetBrains' IDE for Ruby and Ruby on Rails, with code navigation, refactoring, debugging, testing and web-development support.",
    ["Ruby and Rails support", "Debugger and test runner", "Front-end language support", "Built-in version control"], "https://www.jetbrains.com/ruby/", { related: ["jb-webstorm"] }),
  ide("jb-rustrover", "rustrover", "RustRover", "IDE for Rust development.",
    "RustRover is JetBrains' IDE for Rust, with Cargo integration, code analysis, a debugger and refactoring tools.",
    ["Rust editing and code analysis", "Cargo integration", "Debugger", "Built-in version control"], "https://www.jetbrains.com/rust/", { related: ["jb-clion"] }),
  ide("jb-datagrip", "datagrip", "DataGrip", "Database IDE for SQL and multiple database engines.",
    "DataGrip is JetBrains' database IDE. It connects to a range of relational and NoSQL databases and offers SQL completion, a query console, schema navigation and refactoring.",
    ["SQL completion and refactoring", "Query console and data editor", "Schema navigation", "Connects to many database engines"], "https://www.jetbrains.com/datagrip/", { subcategory: "database-tools", related: ["jb-pycharm", "jb-intellij-idea-ultimate"] }),
  {
    ...JB, id: "jb-all-products-pack", slug: "jetbrains-all-products-pack", name: "JetBrains All Products Pack", category: "developer-tools", subcategory: "bundles", featured: true,
    short: "One subscription covering JetBrains' IDEs and .NET and language tools.",
    description: `The All Products Pack is a single JetBrains subscription that covers the company's desktop IDEs, such as IntelliJ IDEA Ultimate, PyCharm, WebStorm, Rider, GoLand and CLion, plus tools like DataGrip and the .NET tools. The exact contents are defined by JetBrains. ${SUB_NOTE}`,
    features: ["IntelliJ IDEA Ultimate, PyCharm, WebStorm and more", "Rider, GoLand, CLion, DataGrip and others", "One subscription for the whole range"],
    bundles: ["jb-intellij-idea-ultimate", "jb-pycharm", "jb-webstorm", "jb-rider", "jb-goland", "jb-clion", "jb-phpstorm", "jb-rubymine", "jb-rustrover", "jb-datagrip"],
    related: ["jb-intellij-idea-ultimate"], sourceUrl: "https://www.jetbrains.com/all/",
  },
];

// ---------- write ----------

const products = [...windowsSpecs, ...microsoft, ...adobe, ...autodesk, ...jetbrains].map(build);
const data: CatalogueData = { products, publishers, categories };
createInMemoryRepository(data); // throws on unknown publishers, categories, subcategories, duplicate ids or slugs

const ids = new Set(products.map((p) => p.id));
for (const p of products) for (const kind of Object.keys(p.relations) as (keyof ProductRelations)[]) for (const r of p.relations[kind]) if (!ids.has(r)) throw new Error(`${p.id}: ${kind} references unknown product ${r}`);

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "products.json"), JSON.stringify(products, null, 2) + "\n");
writeFileSync(join(OUT, "publishers.json"), JSON.stringify(publishers, null, 2) + "\n");
writeFileSync(join(OUT, "categories.json"), JSON.stringify(categories, null, 2) + "\n");
console.log(`Wrote ${products.length} products, ${publishers.length} publishers, ${categories.length} categories to ${OUT}`);
