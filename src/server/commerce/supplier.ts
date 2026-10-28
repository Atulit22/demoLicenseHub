// Supplier model, in code form. The 38-product reference catalogue is NOT the commercial catalogue;
// the commercial one arrives through this path:
//
//   supplier data (feed / price list)
//      -> mapping       SupplierProduct.supplierSku  ->  ProductVariant   (mappingStatus)
//      -> validation    scripts/catalogue/*          (existing importer rules)
//      -> approved catalogue (data/catalogue/approved)   -> ProductVariant (origin "commercial", status via review)
//      -> storefront
//
// Tables: Supplier, SupplierProduct (= supplier SKU), SupplierCost (history), SupplierAvailability (history).

export type SupplierType = "publisher" | "distributor" | "supplier" | "internal";
export type MappingStatus = "unmapped" | "mapped" | "rejected";

export interface SupplierRef {
  id: string;
  type: SupplierType;
  /** The written agreement that lets LicenseHub resell through this supplier is on file. */
  agreementConfirmed: boolean;
  active: boolean;
}

export interface SupplierProductRef {
  supplierId: string;
  supplierSku: string;
  variantId: string | null;
  mappingStatus: MappingStatus;
}

/**
 * A variant counts as authorised for resale only through a mapped supplier product whose supplier is
 * active and has a confirmed agreement. With no suppliers (today) nothing is authorised.
 */
export function resaleAuthorised(variantId: string, supplierProducts: readonly SupplierProductRef[], suppliers: readonly SupplierRef[]): boolean {
  return supplierProducts.some((sp) => {
    if (sp.variantId !== variantId || sp.mappingStatus !== "mapped") return false;
    const s = suppliers.find((x) => x.id === sp.supplierId);
    return Boolean(s && s.active && s.agreementConfirmed);
  });
}

/** A mapping is valid only when it points at one variant and carries the supplier's own SKU. */
export function validateMapping(sp: SupplierProductRef): string[] {
  const errors: string[] = [];
  if (!sp.supplierSku.trim()) errors.push("supplier SKU is required");
  if (sp.mappingStatus === "mapped" && !sp.variantId) errors.push("a mapped supplier product needs a variant");
  if (sp.mappingStatus !== "mapped" && sp.variantId) errors.push("only a mapped supplier product may point at a variant");
  return errors;
}
