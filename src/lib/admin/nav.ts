// The administration navigation. Each entry names the permission that opens its screen; the layout shows an
// administrator only the entries their role holds. Hiding an entry is a convenience: the page and the API behind it
// check the permission themselves.

export interface NavItem {
  href: string;
  label: string;
  permission: string;
  /** Highlighted for these path prefixes too (a detail page keeps its list highlighted). */
  also?: string[];
}
export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const ADMIN_NAV: NavGroup[] = [
  {
    label: "Overview",
    items: [
      { href: "/admin", label: "Dashboard", permission: "dashboard:read" },
      { href: "/admin/reports", label: "Reports", permission: "reports:read" },
    ],
  },
  {
    label: "Catalogue",
    items: [
      { href: "/admin/products", label: "Products", permission: "catalogue:read" },
      { href: "/admin/products/import", label: "Import products", permission: "catalogue:write" },
      { href: "/admin/products/imports", label: "Import history", permission: "catalogue:read" },
      { href: "/admin/families", label: "Product families", permission: "catalogue:read" },
      { href: "/admin/publishers", label: "Publishers", permission: "catalogue:read" },
      { href: "/admin/categories", label: "Categories", permission: "catalogue:read" },
      { href: "/admin/subcategories", label: "Subcategories", permission: "catalogue:read" },
    ],
  },
  {
    label: "Commerce",
    items: [
      { href: "/admin/pricing", label: "Pricing", permission: "pricing:read" },
      { href: "/admin/availability", label: "Availability", permission: "catalogue:read" },
      { href: "/admin/orders", label: "Orders", permission: "orders:read" },
      { href: "/admin/payments", label: "Payments", permission: "payments:read" },
      { href: "/admin/coupons", label: "Discount codes", permission: "coupons:read" },
      { href: "/admin/exceptions", label: "Exceptions", permission: "orders:read" },
    ],
  },
  {
    label: "Supply",
    items: [
      { href: "/admin/suppliers", label: "Suppliers", permission: "supplier:read" },
      { href: "/admin/supplier-mappings", label: "Supplier mappings", permission: "supplier:read" },
    ],
  },
  {
    label: "Customers",
    items: [
      { href: "/admin/customers", label: "Customers", permission: "customers:read" },
      { href: "/admin/support", label: "Support", permission: "support:read" },
    ],
  },
  {
    label: "Licences",
    items: [
      { href: "/admin/licences", label: "Licence inventory", permission: "licences:read" },
      { href: "/admin/inventory", label: "Stock levels", permission: "licences:read" },
      { href: "/admin/licences/batches", label: "Import batches", permission: "licences:read" },
      { href: "/admin/licences/assignments", label: "Assignments", permission: "licences:read" },
    ],
  },
  {
    label: "System",
    items: [
      { href: "/admin/admin-users", label: "Admin users", permission: "admins:read" },
      { href: "/admin/settings", label: "Business settings", permission: "settings:read" },
      { href: "/admin/navigation", label: "Storefront menus", permission: "settings:read" },
      { href: "/admin/configuration", label: "Configuration", permission: "settings:read" },
      { href: "/admin/jobs", label: "Jobs", permission: "settings:read" },
      { href: "/admin/audit", label: "Audit log", permission: "audit:read" },
    ],
  },
];

export function navFor(permissions: readonly string[]): NavGroup[] {
  return ADMIN_NAV.map((g) => ({ ...g, items: g.items.filter((i) => permissions.includes(i.permission)) })).filter((g) => g.items.length > 0);
}
