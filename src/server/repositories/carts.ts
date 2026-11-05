// Server-side cart persistence. The rules (what may be added, at what price, in what quantity) live in
// commerce/cart.ts; this file loads a cart, applies one rule inside a transaction, and writes the result.
//
// Concurrency: every mutation takes a row lock on the cart (`SELECT ... FOR UPDATE`) first, so two requests
// changing the same cart run one after the other and neither overwrites the other's lines.
// Prices: a line's price is whatever the DATABASE says when the line is added (via the product repository);
// there is no price parameter anywhere in this file. The stored snapshot is compared with the current price
// by `checkStoredCart`; a moved price is reported, never silently charged or silently changed.
// Ownership: every function takes a CartOwner and only ever touches that owner's open cart.

import { randomUUID } from "node:crypto";
import { inTransaction, isUniqueViolation, type Db, type Prisma, type PrismaClient } from "../db/prisma";
import { addItem, checkCart, clearCart, refreshPrices, removeItem, setQuantity, type Cart, type CartResult, type LineCheck } from "../commerce/cart";
import { orderability } from "../commerce/variant";
import { DEFAULT_CURRENCY, getVariantByPublicId, getVariantsByIds, lookupFrom } from "./products";

export type CartOwner = { customerId: string } | { sessionTokenHash: string };

export const CART_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface CartLineView {
  /** Public product id (the catalogue product id), as the API exposes it. */
  productId: string;
  quantity: number;
  unitPriceCents: number;
  currency: string;
  priceSnapshotAt: Date;
}
export interface CartView {
  id: string;
  currency: string | null;
  lines: CartLineView[];
}

const ownerWhere = (o: CartOwner): Prisma.CartWhereInput => ("customerId" in o ? { customerId: o.customerId } : { sessionTokenHash: o.sessionTokenHash });

const cartSelect = {
  id: true,
  currency: true,
  items: { select: { variantId: true, quantity: true, unitPriceCents: true, currency: true, priceBasis: true, priceSnapshotAt: true, variant: { select: { catalogueProductId: true } } }, orderBy: { createdAt: "asc" as const } },
} satisfies Prisma.CartSelect;
type CartRow = Prisma.CartGetPayload<{ select: typeof cartSelect }>;

function toDomain(row: CartRow): Cart {
  return {
    id: row.id,
    currency: row.items.length ? row.items[0].currency : null,
    items: row.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity, unitPriceCents: i.unitPriceCents, currency: i.currency, priceBasis: "licensehub" as const, priceSnapshotAt: i.priceSnapshotAt })),
  };
}

function toView(row: CartRow): CartView {
  return {
    id: row.id,
    currency: row.currency,
    lines: row.items.map((i) => ({ productId: i.variant.catalogueProductId, quantity: i.quantity, unitPriceCents: i.unitPriceCents, currency: i.currency, priceSnapshotAt: i.priceSnapshotAt })),
  };
}

export const lockCart = (tx: Prisma.TransactionClient, id: string) => tx.$queryRaw`SELECT id FROM "Cart" WHERE id = ${id} FOR UPDATE`;

// ---------- create / read ----------

/**
 * Returns the owner's open cart, creating it if there is none. A customer has at most one open cart (a unique
 * index); if two requests race to create it, the loser reads the winner's cart instead of failing.
 */
export async function getOrCreateCart(client: PrismaClient, owner: CartOwner, now: Date, currency = DEFAULT_CURRENCY): Promise<CartView> {
  const existing = await getCart(client, owner, now);
  if (existing) return existing;
  try {
    const row = await client.cart.create({
      data: { id: randomUUID(), currency, expiresAt: new Date(now.getTime() + CART_TTL_MS), ...("customerId" in owner ? { customerId: owner.customerId } : { sessionTokenHash: owner.sessionTokenHash }) },
      select: cartSelect,
    });
    return toView(row);
  } catch (e) {
    if (isUniqueViolation(e)) {
      const winner = await getCart(client, owner, now);
      if (winner) return winner;
    }
    throw e;
  }
}

/** The owner's open, unexpired cart, or null. A cart past its expiry reads as absent. */
export async function getCart(db: Db, owner: CartOwner, now: Date): Promise<CartView | null> {
  const row = await db.cart.findFirst({ where: { ...ownerWhere(owner), status: "open", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: cartSelect });
  return row ? toView(row) : null;
}

/** Marks open carts past their expiry as abandoned. Returns how many. Meant for a scheduled job. */
export async function expireStaleCarts(db: Db, now: Date): Promise<number> {
  return (await db.cart.updateMany({ where: { status: "open", expiresAt: { lte: now } }, data: { status: "abandoned" } })).count;
}

// ---------- mutations ----------

export type MutationResult = { ok: true; cart: CartView } | { ok: false; code: Extract<CartResult, { ok: false }>["code"] | "cart_not_found"; reason?: string };

interface Ctx {
  tx: Prisma.TransactionClient;
  row: CartRow;
  cart: Cart;
  now: Date;
}

/** Loads the owner's cart under a row lock, runs `apply`, and writes the difference. One transaction. */
async function mutate(client: PrismaClient, owner: CartOwner, now: Date, apply: (c: Ctx) => Promise<CartResult>): Promise<MutationResult> {
  return inTransaction(client, async (tx) => {
    const found = await tx.cart.findFirst({ where: { ...ownerWhere(owner), status: "open", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { id: true } });
    if (!found) return { ok: false, code: "cart_not_found" } as const;
    await lockCart(tx, found.id);
    const row = (await tx.cart.findUniqueOrThrow({ where: { id: found.id }, select: cartSelect }));
    const result = await apply({ tx, row, cart: toDomain(row), now });
    if (!result.ok) return { ok: false, code: result.code, reason: result.reason } as const;

    const before = new Map(row.items.map((i) => [i.variantId, i]));
    const after = new Map(result.cart.items.map((i) => [i.variantId, i]));
    const removed = [...before.keys()].filter((id) => !after.has(id));
    if (removed.length) await tx.cartItem.deleteMany({ where: { cartId: row.id, variantId: { in: removed } } });
    for (const item of result.cart.items) {
      const prev = before.get(item.variantId);
      if (prev && prev.quantity === item.quantity && prev.unitPriceCents === item.unitPriceCents && prev.currency === item.currency) continue;
      const data = { quantity: item.quantity, unitPriceCents: item.unitPriceCents, currency: item.currency, priceBasis: item.priceBasis, priceSnapshotAt: item.priceSnapshotAt };
      await tx.cartItem.upsert({ where: { cartId_variantId: { cartId: row.id, variantId: item.variantId } }, create: { cartId: row.id, variantId: item.variantId, ...data }, update: data });
    }
    const currency = result.cart.currency ?? row.currency;
    const saved = await tx.cart.update({ where: { id: row.id }, data: { currency, expiresAt: new Date(now.getTime() + CART_TTL_MS) }, select: cartSelect });
    return { ok: true, cart: toView(saved) } as const;
  });
}

/** Adds `quantity` of a product, priced by the database right now. */
export function addCartItem(client: PrismaClient, owner: CartOwner, publicProductId: string, quantity: number, opts: { commerceEnabled: boolean; now: Date }): Promise<MutationResult> {
  return mutate(client, owner, opts.now, async ({ tx, cart, now }) => {
    const variant = await getVariantByPublicId(tx, publicProductId, cart.currency ?? DEFAULT_CURRENCY, opts.now);
    return addItem(cart, variant, quantity, opts.commerceEnabled, now);
  });
}

/** Sets a line's quantity (0 removes it). Raising it re-checks that the product can still be ordered. */
export function setCartItemQuantity(client: PrismaClient, owner: CartOwner, publicProductId: string, quantity: number, opts: { commerceEnabled: boolean; now: Date }): Promise<MutationResult> {
  return mutate(client, owner, opts.now, async ({ tx, row, cart }) => {
    const line = row.items.find((i) => i.variant.catalogueProductId === publicProductId);
    if (!line) return { ok: false, code: "not_in_cart" } as const;
    if (quantity > line.quantity) {
      const variant = (await getVariantsByIds(tx, [line.variantId], line.currency, opts.now))[0] ?? null;
      const o = variant ? orderability(variant, opts.commerceEnabled) : null;
      if (!o || !o.orderable) return { ok: false, code: "not_orderable", reason: o && !o.orderable ? o.reason : "variant_not_found" } as never;
    }
    return setQuantity(cart, line.variantId, quantity);
  });
}

/** The customer accepted the current prices: lines that can still be ordered take them (a new snapshot). One transaction under the cart lock. */
export function refreshCartPrices(client: PrismaClient, owner: CartOwner, opts: { commerceEnabled: boolean; now: Date }): Promise<MutationResult> {
  return mutate(client, owner, opts.now, async ({ tx, row, cart, now }) => {
    const variants = await getVariantsByIds(tx, row.items.map((i) => i.variantId), row.items[0]?.currency ?? cart.currency ?? DEFAULT_CURRENCY, opts.now);
    return { ok: true, cart: refreshPrices(cart, lookupFrom(variants), opts.commerceEnabled, now) } as const;
  });
}

export function removeCartItem(client: PrismaClient, owner: CartOwner, publicProductId: string, now: Date): Promise<MutationResult> {
  return mutate(client, owner, now, async ({ row, cart }) => {
    const line = row.items.find((i) => i.variant.catalogueProductId === publicProductId);
    return line ? removeItem(cart, line.variantId) : ({ ok: false, code: "not_in_cart" } as const);
  });
}

export function clearCartItems(client: PrismaClient, owner: CartOwner, now: Date): Promise<MutationResult> {
  return mutate(client, owner, now, async ({ cart }) => ({ ok: true, cart: clearCart(cart) }) as const);
}

/** The owner's open cart as the domain type, for checkout. Call inside the transaction that will convert it. */
export async function loadDomainCart(db: Db, owner: CartOwner, now: Date): Promise<Cart | null> {
  const row = await db.cart.findFirst({ where: { ...ownerWhere(owner), status: "open", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: cartSelect });
  return row ? toDomain(row) : null;
}

// ---------- checkout preparation ----------

export interface CartCheckLine {
  productId: string;
  check: LineCheck;
}

/**
 * Compares every line with what the database would charge now: still exists, still orderable, same price.
 * Reads only; it never repairs the cart. The future checkout calls this (and createOrder re-checks again).
 */
export async function checkStoredCart(db: Db, owner: CartOwner, commerceEnabled: boolean, now: Date): Promise<CartCheckLine[] | null> {
  const row = await db.cart.findFirst({ where: { ...ownerWhere(owner), status: "open", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: cartSelect });
  if (!row) return null;
  const variants = await getVariantsByIds(db, row.items.map((i) => i.variantId), row.items[0]?.currency, now);
  const checks = checkCart(toDomain(row), lookupFrom(variants), commerceEnabled);
  const publicIds = new Map(row.items.map((i) => [i.variantId, i.variant.catalogueProductId]));
  return checks.map((check) => ({ productId: publicIds.get(check.variantId) ?? check.variantId, check }));
}
