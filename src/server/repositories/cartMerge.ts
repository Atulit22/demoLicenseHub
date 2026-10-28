// Associates an anonymous server cart with a customer at sign-in, by the rules in commerce/cartMerge.ts.
//
// One transaction: both carts are locked (in id order, so two sign-ins cannot deadlock), re-read under the lock,
// merged, and the anonymous cart is retired (status abandoned, its token hash removed, so the old token no longer
// opens anything). A customer keeps at most one OPEN cart (a partial unique index); the merge never creates a second.
// The anonymous token must be presented by the signing-in browser itself: it is the credential for that cart.

import { inTransaction, isUniqueViolation, type PrismaClient } from "../db/prisma";
import type { LineCheck } from "../commerce/cart";
import { mergeLines, type LineNote, type MergeLine } from "../commerce/cartMerge";
import { CART_TTL_MS, checkStoredCart, lockCart } from "./carts";

export type MergeFlag = { productId: string; status: Exclude<LineCheck["status"], "ok">; reason?: string };

export type MergeOutcome =
  | { outcome: "none" }
  | { outcome: "currency_conflict" }
  | { outcome: "adopted" | "merged"; notes: LineNote[]; flagged: MergeFlag[] };

const itemSelect = { variantId: true, quantity: true, unitPriceCents: true, currency: true, priceBasis: true, priceSnapshotAt: true } as const;

export async function mergeAnonymousCart(client: PrismaClient, customerId: string, tokenHash: string, opts: { commerceEnabled: boolean; now: Date }): Promise<MergeOutcome> {
  const { now } = opts;
  const run = () =>
    inTransaction(client, async (tx): Promise<Omit<MergeOutcome, "flagged"> & { notes?: LineNote[] }> => {
      const anonFound = await tx.cart.findFirst({ where: { sessionTokenHash: tokenHash, status: "open" }, select: { id: true } });
      if (!anonFound) return { outcome: "none" };
      const mineFound = await tx.cart.findFirst({ where: { customerId, status: "open" }, select: { id: true } });
      for (const id of [anonFound.id, ...(mineFound ? [mineFound.id] : [])].sort()) await lockCart(tx, id);

      const anon = await tx.cart.findUnique({ where: { id: anonFound.id }, select: { id: true, currency: true, expiresAt: true, status: true, sessionTokenHash: true, items: { select: itemSelect } } });
      if (!anon || anon.status !== "open" || anon.sessionTokenHash !== tokenHash) return { outcome: "none" }; // lost a race to another request
      const retire = (extra: object = {}) => tx.cart.update({ where: { id: anon.id }, data: { sessionTokenHash: null, ...extra }, select: { id: true } });

      if (anon.expiresAt && anon.expiresAt <= now) {
        await retire({ status: "abandoned" });
        return { outcome: "none" };
      }
      if (anon.items.length === 0) {
        await retire({ status: "abandoned" });
        return { outcome: "none" };
      }

      const mine = mineFound ? await tx.cart.findUnique({ where: { id: mineFound.id }, select: { id: true, currency: true, expiresAt: true, items: { select: itemSelect } } }) : null;
      const mineLive = mine && (!mine.expiresAt || mine.expiresAt > now) ? mine : null;
      if (mine && !mineLive) await tx.cart.update({ where: { id: mine.id }, data: { status: "abandoned" }, select: { id: true } });

      const expiresAt = new Date(now.getTime() + CART_TTL_MS);
      if (!mineLive) {
        await retire({ customerId, expiresAt });
        return { outcome: "adopted", notes: [] };
      }

      if (mineLive.items.length > 0 && mineLive.currency !== anon.currency) return { outcome: "currency_conflict" }; // anonymous cart left exactly as it was

      const toLine = (i: (typeof anon.items)[number]): MergeLine => ({ variantId: i.variantId, quantity: i.quantity, unitPriceCents: i.unitPriceCents, currency: i.currency, priceSnapshotAt: i.priceSnapshotAt });
      const { lines, notes } = mergeLines(mineLive.items.map(toLine), anon.items.map(toLine));
      for (const l of lines) {
        const data = { quantity: l.quantity, unitPriceCents: l.unitPriceCents, currency: l.currency, priceBasis: "licensehub" as const, priceSnapshotAt: l.priceSnapshotAt };
        await tx.cartItem.upsert({ where: { cartId_variantId: { cartId: mineLive.id, variantId: l.variantId } }, create: { cartId: mineLive.id, variantId: l.variantId, ...data }, update: data });
      }
      await tx.cart.update({ where: { id: mineLive.id }, data: { currency: anon.currency, expiresAt }, select: { id: true } });
      await retire({ status: "abandoned", customerId });
      return { outcome: "merged", notes };
    });

  let result: Awaited<ReturnType<typeof run>>;
  try {
    result = await run();
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    result = await run(); // the customer's cart appeared while we were adopting: run again as a merge
  }
  if (result.outcome !== "adopted" && result.outcome !== "merged") return result as MergeOutcome;

  // Re-check every line against today's catalogue. Flag, never drop.
  const checks = (await checkStoredCart(client, { customerId }, opts.commerceEnabled, now)) ?? [];
  const flagged: MergeFlag[] = checks
    .filter((c) => c.check.status !== "ok")
    .map((c) => ({ productId: c.productId, status: c.check.status as MergeFlag["status"], ...(c.check.status === "not_orderable" ? { reason: c.check.reason } : {}) }));
  return { outcome: result.outcome, notes: result.notes ?? [], flagged };
}
