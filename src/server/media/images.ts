// Product image storage. SERVER-ONLY.
//
// Where the bytes live is behind `ImageStore`. The shipped implementation keeps them in PostgreSQL (table MediaFile): that is the one place
// every host already has, it is backed up and restored with the rest of the data, it needs no credentials and no local disk (a serverless
// host has none that persists). The trade-off is database size, which the 2 MB per-image limit and the 10-images-per-product limit
// bound; if the catalogue's images ever outgrow that, an object-store implementation of this interface (S3, R2, a platform blob store) can
// replace it without touching the admin or the storefront: images are referenced by path (/media/<id>), never by where they are stored.
//
// Safety: the type is detected from the bytes (PNG, JPEG, WebP only; never SVG or anything scriptable, never the upload's declared type), the
// size is capped, and the file is served with nosniff and a CSP that forbids everything, so even a crafted file cannot run in the browser.

import { createHash } from "node:crypto";
import type { Db } from "../db/prisma";

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGES_PER_PRODUCT = 10;
export type ImageType = "image/png" | "image/jpeg" | "image/webp";

/** The image type the bytes really are, or null (not an allowed image, or truncated). */
export function sniffImage(b: Uint8Array): ImageType | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (b.length >= 24 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) && at(12, 0x49, 0x48, 0x44, 0x52)) return "image/png"; // signature + IHDR
  if (b.length >= 4 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 16 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp"; // RIFF....WEBP
  return null;
}

export const MEDIA_PATH_RE = /^\/media\/([A-Za-z0-9]{20,40})$/;
export const mediaPath = (id: string) => `/media/${id}`;
/** The MediaFile id a stored image path refers to, or null when the path is not one of ours. */
export const mediaIdOf = (path: string | null | undefined): string | null => (path ? (MEDIA_PATH_RE.exec(path)?.[1] ?? null) : null);

export interface StoredImage {
  id: string;
  contentType: ImageType;
  byteSize: number;
  sha256: string;
  data: Uint8Array;
}

export interface ImageStore {
  put(db: Db, bytes: Uint8Array, createdBy: string | null): Promise<{ id: string; contentType: ImageType; byteSize: number }>;
  get(db: Db, id: string): Promise<StoredImage | null>;
  remove(db: Db, id: string): Promise<void>;
}

export type PutRefusal = "empty" | "too_large" | "not_an_image";

/** Validates before anything is stored. */
export function checkUpload(bytes: Uint8Array): { ok: true; contentType: ImageType } | { ok: false; code: PutRefusal } {
  if (bytes.length === 0) return { ok: false, code: "empty" };
  if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, code: "too_large" };
  const contentType = sniffImage(bytes);
  return contentType ? { ok: true, contentType } : { ok: false, code: "not_an_image" };
}

export const postgresImageStore: ImageStore = {
  async put(db, bytes, createdBy) {
    const checked = checkUpload(bytes);
    if (!checked.ok) throw new Error(`image refused: ${checked.code}`); // callers check first; this is the last line of defence
    const row = await db.mediaFile.create({
      data: { contentType: checked.contentType, byteSize: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), data: Buffer.from(bytes), createdBy },
      select: { id: true, contentType: true, byteSize: true },
    });
    return { id: row.id, contentType: row.contentType as ImageType, byteSize: row.byteSize };
  },
  async get(db, id) {
    const row = await db.mediaFile.findUnique({ where: { id } });
    return row ? { id: row.id, contentType: row.contentType as ImageType, byteSize: row.byteSize, sha256: row.sha256, data: row.data } : null;
  },
  async remove(db, id) {
    await db.mediaFile.deleteMany({ where: { id } });
  },
};
