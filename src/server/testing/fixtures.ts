// Test-only data for the integration tests. Every record built here is synthetic and says so: slugs and ids
// start with "test-", the source is "TEST FIXTURE ONLY", and prices, SKUs, suppliers and licence keys are
// invented for the test and exist only inside the throw-away test database. Never imported by application code.

import { currentConsent } from "../../lib/legal";
import type { PrismaClient } from "../db/prisma";
import { fulfilOrder, type FulfilOutcome } from "../repositories/licences";
import { TEST_FIXTURE_CATEGORY_SLUG, TEST_FIXTURE_PUBLISHER_SLUG, TEST_FIXTURE_SOURCE } from "../repositories/fixtureVisibility";
import type { ApiDeps, Session } from "../commerce/http";

export const NOW = new Date("2030-01-15T10:00:00.000Z");
export const TEST_KEY = Buffer.alloc(32, 7);
export const SITE = "https://shop.example.test";

/** An environment in which the commerce switch can be ON, for isolated tests only. The defaults stay off. */
export const ENABLED_ENV = {
  COMMERCE_ENABLED: "true",
  NEXT_PUBLIC_SITE_URL: SITE,
  DATABASE_URL: "postgresql://test-only",
  PAYMENT_PROVIDER: "fake",
  PAYMENT_SECRET_KEY: "test-secret",
  PAYMENT_WEBHOOK_SECRET: "test-webhook-secret",
  ENCRYPTION_KEY: TEST_KEY.toString("base64"),
  // A made-up country "XX": not any real jurisdiction's rates.
  TAX_RULES_JSON: JSON.stringify([{ id: "test-xx-standard", country: "XX", taxClass: "standard", rateBps: 2500 }, { id: "test-xx-zero", country: "XX", taxClass: "zero", rateBps: 0 }]),
} as const;

/** The checkout consent a customer submits after ticking both boxes (the current legal versions). */
export const CONSENT = currentConsent();

export const ADDRESS = { name: "Test Customer", company: null, line1: "1 Test Street", line2: null, city: "Testville", region: null, postalCode: "T1 1TT", countryCode: "XX", vatId: null };

export interface TestVariant {
  id: string;
  publicId: string;
}

export interface VariantOptions {
  key: string;
  name?: string;
  /** null = no selling price row at all */
  priceCents?: number | null;
  currency?: string;
  priceBasis?: "licensehub" | "publisher_reference";
  status?: "draft" | "pending_review" | "active" | "inactive" | "discontinued";
  origin?: "reference" | "commercial";
  availability?: "in_stock" | "low_stock" | "out_of_stock" | "unavailable" | "unknown";
  stockQuantity?: number | null;
  taxClass?: "standard" | "reduced" | "zero" | "exempt" | "unknown";
  sku?: string | null;
  /** "authorised" = mapped to an active supplier with a confirmed agreement; "unconfirmed" = agreement not confirmed; "none" = no mapping */
  supplier?: "authorised" | "unconfirmed" | "none";
}

async function base(db: PrismaClient) {
  const publisher = await db.publisher.upsert({ where: { slug: TEST_FIXTURE_PUBLISHER_SLUG }, create: { slug: TEST_FIXTURE_PUBLISHER_SLUG, name: "Test Publisher" }, update: {} });
  const category = await db.category.upsert({ where: { slug: TEST_FIXTURE_CATEGORY_SLUG }, create: { slug: TEST_FIXTURE_CATEGORY_SLUG, name: "Test Category" }, update: {} });
  return { publisher, category };
}

/** A sellable-by-default test variant. Override one field to break one rule. */
export async function createVariant(db: PrismaClient, o: VariantOptions): Promise<TestVariant> {
  const { publisher, category } = await base(db);
  const family = await db.productFamily.upsert({ where: { catalogueFamilyId: `test-family-${o.key}` }, create: { catalogueFamilyId: `test-family-${o.key}`, publisherId: publisher.id, categoryId: category.id }, update: {} });
  const variant = await db.productVariant.create({
    data: {
      catalogueProductId: `test-${o.key}`,
      familyId: family.id,
      slug: `test-${o.key}`,
      sku: o.sku === undefined ? null : o.sku,
      name: o.name ?? `Test Product ${o.key}`,
      variantLabel: "1 device",
      platforms: ["Windows"],
      licenceType: "perpetual",
      devices: 1,
      users: 1,
      region: "EU",
      taxClass: o.taxClass ?? "standard",
      status: o.status ?? "active",
      origin: o.origin ?? "commercial",
      availability: o.availability ?? "in_stock",
      stockQuantity: o.stockQuantity ?? null,
      sourceName: TEST_FIXTURE_SOURCE,
    },
  });
  if (o.priceCents !== null) {
    await db.variantPrice.create({ data: { variantId: variant.id, currency: o.currency ?? "EUR", sellingPriceCents: o.priceCents ?? 10_000, priceBasis: o.priceBasis ?? "licensehub" } });
  }
  const mode = o.supplier ?? "authorised";
  if (mode !== "none") {
    const supplier = await db.supplier.upsert({
      where: { slug: `test-supplier-${mode}` },
      create: { slug: `test-supplier-${mode}`, name: `Test Supplier ${mode}`, type: "distributor", agreementConfirmed: mode === "authorised" },
      update: {},
    });
    await db.supplierProduct.create({ data: { supplierId: supplier.id, supplierSku: `TEST-SUP-${o.key}`, variantId: variant.id, mappingStatus: "mapped" } });
  }
  return { id: variant.id, publicId: `test-${o.key}` };
}

export async function createCustomer(db: PrismaClient, email: string, opts: { verified?: boolean } = {}): Promise<string> {
  return (await db.customer.create({ data: { email, emailVerifiedAt: opts.verified === false ? null : NOW }, select: { id: true } })).id;
}

export const customerSession = (id: string): Session => ({ kind: "customer", id });
export const adminSession = (id = "test-admin"): Session => ({ kind: "admin", id, role: "super_admin" });

/**
 * Deps that exercise REAL authentication: no injected authenticator, so a request is signed in only by a
 * valid session cookie issued by the sign-in endpoints. Pass a MemoryEmailSender to read the emailed tokens.
 */
export function realAuthDeps(db: PrismaClient, opts: { env?: Record<string, string | undefined>; now?: () => Date; email?: ApiDeps["email"] } = {}): Partial<ApiDeps> {
  return { env: opts.env ?? ENABLED_ENV, db: async () => db, now: opts.now ?? (() => NOW), ...(opts.email ? { email: opts.email } : {}) };
}

/** Deps for running the real handlers against a test database with a chosen authenticated session. */
export function testDeps(db: PrismaClient, opts: { session?: Session | null; env?: Record<string, string | undefined>; now?: Date } = {}): Partial<ApiDeps> {
  return {
    env: opts.env ?? ENABLED_ENV,
    authenticate: async (request) => {
      // A test identifies the caller with a header; no real authentication exists or is simulated beyond this.
      const as = request.headers.get("x-test-session");
      if (as === "none") return null;
      if (as?.startsWith("customer:")) return customerSession(as.slice(9));
      if (as?.startsWith("admin:")) return adminSession(as.slice(6));
      return opts.session ?? null;
    },
    db: async () => db,
    now: () => opts.now ?? NOW,
  };
}

// ---------- a staff member's approval, for tests ----------
// Payment confirmation never selects or assigns a key (see settleProviderEvent). Tests that need a FULFILLED order model what staff do in
// Admin > Orders: they explicitly choose the key(s) for every line and approve. `staffChoice` picks keys the way a person scanning stock would
// (the keys already held for the line first, then the oldest available), and returns fewer than the quantity when stock is short.

/** The keys a staff member would select for every line of an order: order item id -> inventory ids. */
export async function staffChoice(db: PrismaClient, orderId: string, now: Date = NOW, exclude: readonly string[] = []): Promise<Record<string, string[]>> {
  const items = await db.orderItem.findMany({ where: { orderId }, select: { id: true, variantId: true, quantity: true }, orderBy: { id: "asc" } });
  const out: Record<string, string[]> = {};
  const used = new Set<string>(exclude);
  for (const i of items) {
    const rows = await db.licenceInventory.findMany({
      where: { variantId: i.variantId ?? "none", AND: [{ OR: [{ status: "available" }, { status: "reserved", reservedForOrderItemId: i.id }, { status: "reserved", reservedUntil: { lte: now } }] }, { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }] },
      select: { id: true, reservedForOrderItemId: true, createdAt: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    rows.sort((a, b) => Number(b.reservedForOrderItemId === i.id) - Number(a.reservedForOrderItemId === i.id));
    out[i.id] = rows.filter((r) => !used.has(r.id)).slice(0, i.quantity).map((r) => r.id);
    for (const id of out[i.id]) used.add(id);
  }
  return out;
}

/** Approve an order the way staff do: with an explicit key choice for every line. Sends the licence-ready email like the real approval. */
export async function staffFulfil(db: PrismaClient, orderId: string, o: { actor?: string; now?: Date; choice?: Record<string, readonly string[]> } = {}): Promise<FulfilOutcome> {
  const now = o.now ?? NOW;
  return fulfilOrder(db, orderId, { id: o.actor ?? "admin:test-admin" }, now, undefined, { siteUrl: SITE }, o.choice ?? (await staffChoice(db, orderId, now)));
}
