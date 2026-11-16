// Product image management for administrators: upload, edit the rights record, set the main image, remove. Images live in the product's
// `images` JSON (the shape the storefront already reads: { url, localPath, alt, role, rights, rightsRef }); an uploaded file's localPath is
// /media/<id> and its bytes are in MediaFile (src/server/media/images.ts).
//
// RIGHTS ARE NEVER ASSUMED. An upload is stored as "unverified" and is not shown anywhere on the storefront until someone records that the
// image is authorised and where that permission is written down (rightsRef). Marking an image authorised is an approval: it needs
// catalogue:approve, like activating a product, because it is a statement the business is answerable for. Nothing here decides what is
// licensed; it only records what an administrator asserts, with their name in the audit log.

import { inTransaction, type PrismaClient } from "../db/prisma";
import { fail, isRecord, ok, unknownKeys, type Result } from "../commerce/validation";
import { AdminRuleError } from "../admin/rules";
import { checkUpload, MAX_IMAGE_BYTES, MAX_IMAGES_PER_PRODUCT, mediaIdOf, mediaPath, postgresImageStore, type ImageStore } from "../media/images";
import { appendAudit, type AuditActor } from "./adminAudit";

interface StoredImage {
  url: string | null;
  localPath: string | null;
  alt: string | null;
  role: "primary" | "gallery";
  rights: "authorized" | "unverified";
  rightsRef: string | null;
  [k: string]: unknown;
}

const NO_CONTROL = /[\u0000-\u001f\u007f]/;
const notFound = (what: string) => new AdminRuleError("not_found", `${what} was not found.`);

// ---------- request parsing ----------

export interface ImageAdd {
  bytes: Uint8Array;
  alt: string | null;
  role: "primary" | "gallery";
  rightsAuthorized: boolean;
  rightsRef: string | null;
}
export interface ImageEdit {
  index: number;
  alt?: string | null;
  role?: "primary" | "gallery";
  rightsAuthorized?: boolean;
  rightsRef?: string | null;
}
export interface ImageRemove {
  index: number;
}

function textField(b: Record<string, unknown>, key: string, max: number, errors: string[]): string | null | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (typeof v !== "string" || v.trim().length > max || NO_CONTROL.test(v)) {
    errors.push(`${key} must be text of at most ${max} characters`);
    return undefined;
  }
  return v.normalize("NFC").trim() || null;
}

function rightsErrors(authorized: boolean | undefined, ref: string | null | undefined, errors: string[]) {
  if (authorized === true && (!ref || ref.length < 3)) errors.push("rightsRef is required to mark an image authorised: say where the permission is recorded (a contract, an email, a licence id)");
}

export function parseImageAdd(body: unknown): Result<ImageAdd> {
  if (!isRecord(body)) return fail("body must be a JSON object");
  const errors = unknownKeys(body, ["contentBase64", "alt", "role", "rightsAuthorized", "rightsRef"]);
  const b64 = body.contentBase64;
  let bytes = new Uint8Array(0);
  if (typeof b64 !== "string" || b64.length === 0) errors.push("contentBase64 is required");
  else if (b64.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) errors.push(`the image must be a base64 file of at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
  else {
    bytes = Buffer.from(b64, "base64");
    const checked = checkUpload(bytes);
    if (!checked.ok) errors.push(checked.code === "too_large" ? `the image is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB` : checked.code === "empty" ? "the image is empty" : "the file is not a PNG, JPEG or WebP image");
  }
  const alt = textField(body, "alt", 200, errors);
  const rightsRef = textField(body, "rightsRef", 300, errors);
  if (body.role !== undefined && body.role !== "primary" && body.role !== "gallery") errors.push('role must be "primary" or "gallery"');
  if (body.rightsAuthorized !== undefined && typeof body.rightsAuthorized !== "boolean") errors.push("rightsAuthorized must be true or false");
  const rightsAuthorized = body.rightsAuthorized === true;
  rightsErrors(rightsAuthorized, rightsRef, errors);
  return errors.length ? fail(...errors) : ok({ bytes, alt: alt ?? null, role: body.role === "primary" ? "primary" : "gallery", rightsAuthorized, rightsRef: rightsRef ?? null });
}

export function parseImageEdit(body: unknown): Result<ImageEdit> {
  if (!isRecord(body)) return fail("body must be a JSON object");
  const errors = unknownKeys(body, ["index", "alt", "role", "rightsAuthorized", "rightsRef"]);
  if (typeof body.index !== "number" || !Number.isInteger(body.index) || body.index < 0 || body.index >= 50) errors.push("index must identify an image");
  const out: ImageEdit = { index: typeof body.index === "number" ? body.index : -1 };
  const alt = textField(body, "alt", 200, errors);
  if (alt !== undefined) out.alt = alt;
  const rightsRef = textField(body, "rightsRef", 300, errors);
  if (rightsRef !== undefined) out.rightsRef = rightsRef;
  if (body.role !== undefined) {
    if (body.role !== "primary" && body.role !== "gallery") errors.push('role must be "primary" or "gallery"');
    else out.role = body.role;
  }
  if (body.rightsAuthorized !== undefined) {
    if (typeof body.rightsAuthorized !== "boolean") errors.push("rightsAuthorized must be true or false");
    else out.rightsAuthorized = body.rightsAuthorized;
  }
  if (errors.length === 0 && Object.keys(out).length === 1) errors.push("nothing to change");
  return errors.length ? fail(...errors) : ok(out);
}

export function parseImageRemove(body: unknown): Result<ImageRemove> {
  if (!isRecord(body)) return fail("body must be a JSON object");
  const errors = unknownKeys(body, ["index"]);
  if (typeof body.index !== "number" || !Number.isInteger(body.index) || body.index < 0 || body.index >= 50) errors.push("index must identify an image");
  return errors.length ? fail(...errors) : ok({ index: body.index as number });
}

// ---------- commands ----------

async function load(tx: Parameters<Parameters<typeof inTransaction>[1]>[0], variantId: string): Promise<StoredImage[]> {
  // Row lock: two administrators editing one product's images take turns instead of overwriting each other.
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "ProductVariant" WHERE id = ${variantId} FOR UPDATE`;
  if (rows.length === 0) throw notFound("The product");
  const row = await tx.productVariant.findUniqueOrThrow({ where: { id: variantId }, select: { images: true } });
  return (Array.isArray(row.images) ? row.images : []).filter((i) => isRecord(i)) as StoredImage[];
}

const save = (tx: Parameters<Parameters<typeof inTransaction>[1]>[0], variantId: string, images: StoredImage[]) =>
  tx.productVariant.update({ where: { id: variantId }, data: { images: images as never }, select: { id: true } });

/** The first image becomes the primary one; at most one image is primary. */
function normaliseRoles(images: StoredImage[], preferred: number | null): StoredImage[] {
  const primaryAt = preferred ?? images.findIndex((i) => i.role === "primary");
  return images.map((img, i) => ({ ...img, role: i === (primaryAt >= 0 ? primaryAt : 0) ? "primary" : "gallery" }));
}

export async function addProductImage(client: PrismaClient, actor: AuditActor, variantId: string, input: ImageAdd, opts: { canApprove: boolean; store?: ImageStore }) {
  const store = opts.store ?? postgresImageStore;
  if (input.rightsAuthorized && !opts.canApprove) throw new AdminRuleError("forbidden", "Marking an image as authorised is an approval and needs the catalogue:approve permission. Upload it as unverified and ask an approver to record the rights.");
  return inTransaction(client, async (tx) => {
    const images = await load(tx, variantId);
    if (images.length >= MAX_IMAGES_PER_PRODUCT) throw new AdminRuleError("conflict", `A product can have at most ${MAX_IMAGES_PER_PRODUCT} images.`);
    const stored = await store.put(tx, input.bytes, actor.adminId);
    const next: StoredImage = { url: null, localPath: mediaPath(stored.id), alt: input.alt, role: input.role, rights: input.rightsAuthorized ? "authorized" : "unverified", rightsRef: input.rightsRef };
    const all = normaliseRoles([...images, next], input.role === "primary" || images.length === 0 ? images.length : null);
    await save(tx, variantId, all);
    await appendAudit(tx, actor, { action: "product.image_add", entityType: "ProductVariant", entityId: variantId, metadata: { mediaId: stored.id, contentType: stored.contentType, bytes: stored.byteSize, rights: next.rights, rightsRef: next.rightsRef, role: next.role } });
    return { id: variantId, mediaId: stored.id, index: all.length - 1 };
  });
}

export async function editProductImage(client: PrismaClient, actor: AuditActor, variantId: string, input: ImageEdit, opts: { canApprove: boolean }) {
  return inTransaction(client, async (tx) => {
    const images = await load(tx, variantId);
    const cur = images[input.index];
    if (!cur) throw notFound("The image");
    const next: StoredImage = { ...cur };
    if (input.alt !== undefined) next.alt = input.alt;
    if (input.rightsRef !== undefined) next.rightsRef = input.rightsRef;
    if (input.rightsAuthorized !== undefined) next.rights = input.rightsAuthorized ? "authorized" : "unverified";
    const errors: string[] = [];
    rightsErrors(next.rights === "authorized", next.rightsRef, errors);
    if (errors.length) throw new AdminRuleError("conflict", errors[0]);
    const rightsChanged = next.rights !== cur.rights || next.rightsRef !== cur.rightsRef;
    // Authorising, changing what authorises it, or withdrawing the authorisation is an approval either way.
    if (rightsChanged && !opts.canApprove) throw new AdminRuleError("forbidden", "Changing an image's rights record is an approval and needs the catalogue:approve permission.");
    if (next.rights === "authorized" && !next.localPath) throw new AdminRuleError("conflict", "Only an uploaded image can be authorised: a web address is a source, not a hosted file.");
    const list = images.map((x, i) => (i === input.index ? next : x));
    const all = normaliseRoles(list, input.role === "primary" ? input.index : null);
    if (input.role === "gallery" && all.length > 0 && !all.some((i) => i.role === "primary")) all[0].role = "primary";
    await save(tx, variantId, all);
    await appendAudit(tx, actor, {
      action: "product.image_edit", entityType: "ProductVariant", entityId: variantId,
      metadata: { index: input.index, mediaId: mediaIdOf(cur.localPath), ...(rightsChanged ? { rights: { from: cur.rights, to: next.rights }, rightsRef: next.rightsRef } : {}), ...(input.alt !== undefined ? { alt: "changed" } : {}), ...(input.role ? { role: input.role } : {}) },
    });
    return { id: variantId, changed: true };
  });
}

export async function removeProductImage(client: PrismaClient, actor: AuditActor, variantId: string, input: ImageRemove, opts: { store?: ImageStore } = {}) {
  const store = opts.store ?? postgresImageStore;
  return inTransaction(client, async (tx) => {
    const images = await load(tx, variantId);
    const cur = images[input.index];
    if (!cur) throw notFound("The image");
    const rest = normaliseRoles(images.filter((_, i) => i !== input.index), null);
    await save(tx, variantId, rest);
    // The stored file goes with its record, unless another product's image list still points at it (a duplicated product shares paths).
    const mediaId = mediaIdOf(cur.localPath);
    let fileRemoved = false;
    if (mediaId) {
      const shared = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "ProductVariant" WHERE id <> ${variantId} AND position(${`/media/${mediaId}`} in images::text) > 0`;
      if ((shared[0]?.n ?? 0) === 0) {
        await store.remove(tx, mediaId);
        fileRemoved = true;
      }
    }
    await appendAudit(tx, actor, { action: "product.image_remove", entityType: "ProductVariant", entityId: variantId, metadata: { index: input.index, mediaId, fileRemoved, rights: cur.rights } });
    return { id: variantId, removed: true };
  });
}
