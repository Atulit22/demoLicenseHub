-- Integrity rules Prisma's schema language cannot express. They stop bad data at the database,
-- whatever application code writes it.

-- Money is whole minor units and never negative.
ALTER TABLE "VariantPrice" ADD CONSTRAINT "VariantPrice_amounts_nonnegative"
  CHECK (("referencePriceCents" IS NULL OR "referencePriceCents" >= 0)
     AND ("sellingPriceCents" IS NULL OR "sellingPriceCents" >= 0)
     AND ("listPriceCents" IS NULL OR "listPriceCents" >= 0));

-- A selling price must say whose price it is, and a basis without a price is meaningless.
ALTER TABLE "VariantPrice" ADD CONSTRAINT "VariantPrice_basis_matches_price"
  CHECK (("sellingPriceCents" IS NULL) = ("priceBasis" IS NULL));

-- A publisher reference price is information, never a selling price.
ALTER TABLE "VariantPrice" ADD CONSTRAINT "VariantPrice_no_publisher_selling_price"
  CHECK ("priceBasis" IS NULL OR "priceBasis" = 'licensehub');

ALTER TABLE "SupplierCost" ADD CONSTRAINT "SupplierCost_nonnegative" CHECK ("costCents" >= 0);

ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_quantity_positive" CHECK ("quantity" > 0 AND "quantity" <= 999);
ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_price_nonnegative" CHECK ("unitPriceCents" >= 0);
ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_licensehub_priced" CHECK ("priceBasis" = 'licensehub');

ALTER TABLE "Order" ADD CONSTRAINT "Order_amounts_nonnegative"
  CHECK ("subtotalCents" >= 0 AND "discountCents" >= 0 AND "taxCents" >= 0 AND "totalCents" >= 0);
ALTER TABLE "Order" ADD CONSTRAINT "Order_total_adds_up"
  CHECK ("totalCents" = "subtotalCents" - "discountCents" + "taxCents");

ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_amounts_nonnegative" CHECK ("unitPriceCents" >= 0 AND "taxCents" >= 0 AND "totalCents" >= 0);

ALTER TABLE "Payment" ADD CONSTRAINT "Payment_amount_positive" CHECK ("amountCents" > 0);

-- A sold licence must exist in the inventory in the right state: a key is in at most one assignment
-- (LicenceAssignment.inventoryId is UNIQUE), and only reserved/assigned/delivered keys carry one.
ALTER TABLE "LicenceInventory" ADD CONSTRAINT "LicenceInventory_cost_nonnegative"
  CHECK ("acquisitionCostCents" IS NULL OR "acquisitionCostCents" >= 0);
ALTER TABLE "LicenceInventory" ADD CONSTRAINT "LicenceInventory_cost_has_currency"
  CHECK (("acquisitionCostCents" IS NULL) = ("currency" IS NULL));

-- Only one open cart per customer keeps "my basket" unambiguous.
CREATE UNIQUE INDEX "Cart_one_open_per_customer" ON "Cart" ("customerId") WHERE "status" = 'open' AND "customerId" IS NOT NULL;
