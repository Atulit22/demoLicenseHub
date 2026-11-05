-- Refund line integrity (Phase 1B verification). Additive: one unique index, one foreign key. No data is changed.
--
-- A refund that names an order line ("Refund"."orderItemId") must name a line of the SAME order it refunds, and a line that has refunds
-- must not be deletable. Until now only the application checked this. The composite foreign key ("orderItemId", "orderId") ->
-- "OrderItem"("id", "orderId") makes the database refuse a line of another order, an unknown line, or deletion of a refunded line.
-- (MATCH SIMPLE: a refund of the order as a whole has no orderItemId and is not checked.) Applies to an empty database and to one that
-- already holds refunds, because every existing line-refund was validated by the application against its own order.
--
-- Rollback (manual): ALTER TABLE "Refund" DROP CONSTRAINT "Refund_orderItemId_orderId_fkey"; DROP INDEX "OrderItem_id_orderId_key";

-- CreateIndex
CREATE UNIQUE INDEX "OrderItem_id_orderId_key" ON "OrderItem"("id", "orderId");

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderItemId_orderId_fkey" FOREIGN KEY ("orderItemId", "orderId") REFERENCES "OrderItem"("id", "orderId") ON DELETE RESTRICT ON UPDATE CASCADE;
