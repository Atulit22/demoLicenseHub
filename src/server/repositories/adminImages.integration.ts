// Product images on real PostgreSQL: the file is stored with its record, rights are never assumed, authorising needs the approval
// permission, and a bad file (SVG, a renamed script, too large) never reaches storage.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { AdminRuleError } from "../admin/rules";
import { MAX_IMAGES_PER_PRODUCT, MAX_IMAGE_BYTES, mediaIdOf, sniffImage } from "../media/images";
import { createVariant } from "../testing/fixtures";
import { startTestDatabase, type TestDatabase } from "../testing/testdb";
import { addProductImage, editProductImage, parseImageAdd, removeProductImage } from "./adminImages";

let t: TestDatabase;
before(async () => {
  t = await startTestDatabase();
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.reset();
});

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const png = () => Buffer.from(PNG_B64, "base64");
const actor = { adminId: "test-admin", adminEmail: "admin@example.test", correlationId: "corr-0001" };
const images = async (id: string) => (await t.db.productVariant.findUniqueOrThrow({ where: { id }, select: { images: true } })).images as { localPath: string; rights: string; rightsRef: string | null; role: string }[];
const base = (extra: object = {}) => ({ bytes: png(), alt: "Box", role: "gallery" as const, rightsAuthorized: false, rightsRef: null, ...extra });

test("magic bytes decide the type: PNG, JPEG and WebP pass; SVG, HTML and a script renamed .png do not", () => {
  assert.equal(sniffImage(png()), "image/png");
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])), "image/jpeg");
  assert.equal(sniffImage(Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 ")])), "image/webp");
  for (const bad of ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "<html><script>alert(1)</script>", "GIF89a......................."]) assert.equal(sniffImage(Buffer.from(bad)), null, bad);
  assert.equal(sniffImage(Buffer.alloc(0)), null);
});

test("the request parser refuses non-images, oversize files, unknown fields and an authorisation without a rights record", () => {
  assert.equal(parseImageAdd({ contentBase64: PNG_B64 }).ok, true);
  assert.equal(parseImageAdd({ contentBase64: Buffer.from("<svg onload=alert(1)>").toString("base64") }).ok, false);
  assert.equal(parseImageAdd({ contentBase64: Buffer.alloc(MAX_IMAGE_BYTES + 1, 1).toString("base64") }).ok, false);
  assert.equal(parseImageAdd({ contentBase64: PNG_B64, price: 1 }).ok, false);
  assert.equal(parseImageAdd({ contentBase64: PNG_B64, rightsAuthorized: true }).ok, false, "authorised needs a rights reference");
  assert.equal(parseImageAdd({ contentBase64: PNG_B64, rightsAuthorized: true, rightsRef: "Licence agreement 2026-11-02" }).ok, true);
  assert.equal(parseImageAdd({ contentBase64: "not base64!!" }).ok, false);
});

test("an upload is stored as unverified, with its bytes in the database and an audit record", async () => {
  const v = await createVariant(t.db, { key: "img1" });
  const out = await addProductImage(t.db, actor, v.id, base(), { canApprove: false });
  const [img] = await images(v.id);
  assert.equal(img.localPath, `/media/${out.mediaId}`);
  assert.equal(img.rights, "unverified");
  assert.equal(img.role, "primary", "the first image is the main one");
  const file = await t.db.mediaFile.findUniqueOrThrow({ where: { id: out.mediaId } });
  assert.equal(file.contentType, "image/png");
  assert.deepEqual(Buffer.from(file.data), png());
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "product.image_add", entityId: v.id } }), 1);
});

test("authorising needs catalogue:approve and a rights record; without approval the request is refused and nothing is stored", async () => {
  const v = await createVariant(t.db, { key: "img2" });
  await assert.rejects(addProductImage(t.db, actor, v.id, base({ rightsAuthorized: true, rightsRef: "Contract 7" }), { canApprove: false }), (e) => e instanceof AdminRuleError && e.code === "forbidden");
  assert.equal(await t.db.mediaFile.count(), 0);
  await addProductImage(t.db, actor, v.id, base({ rightsAuthorized: true, rightsRef: "Contract 7" }), { canApprove: true });
  assert.equal((await images(v.id))[0].rights, "authorized");
});

test("editing rights: approval required both ways; a ref is required; the main image is unique", async () => {
  const v = await createVariant(t.db, { key: "img3" });
  await addProductImage(t.db, actor, v.id, base(), { canApprove: false });
  await addProductImage(t.db, actor, v.id, base({ role: "primary" }), { canApprove: false });
  assert.deepEqual((await images(v.id)).map((i) => i.role), ["gallery", "primary"]);
  await assert.rejects(editProductImage(t.db, actor, v.id, { index: 0, rightsAuthorized: true, rightsRef: "Contract 7" }, { canApprove: false }), (e) => e instanceof AdminRuleError && e.code === "forbidden");
  await assert.rejects(editProductImage(t.db, actor, v.id, { index: 0, rightsAuthorized: true }, { canApprove: true }), (e) => e instanceof AdminRuleError && e.code === "conflict");
  await editProductImage(t.db, actor, v.id, { index: 0, rightsAuthorized: true, rightsRef: "Email 2026-11-03" }, { canApprove: true });
  assert.equal((await images(v.id))[0].rights, "authorized");
  await editProductImage(t.db, actor, v.id, { index: 0, role: "primary" }, { canApprove: false }); // role needs only catalogue:write
  assert.deepEqual((await images(v.id)).map((i) => i.role), ["primary", "gallery"]);
  await assert.rejects(editProductImage(t.db, actor, v.id, { index: 0, rightsAuthorized: false }, { canApprove: false }), (e) => e instanceof AdminRuleError && e.code === "forbidden", "withdrawing rights is an approval too");
  assert.equal(await t.db.adminAuditLog.count({ where: { action: "product.image_edit" } }), 2);
});

test("removing an image deletes its file, keeps one main image, and leaves a file another product still uses", async () => {
  const a = await createVariant(t.db, { key: "img4a" });
  const b = await createVariant(t.db, { key: "img4b" });
  const first = await addProductImage(t.db, actor, a.id, base(), { canApprove: false });
  await addProductImage(t.db, actor, a.id, base(), { canApprove: false });
  await t.db.productVariant.update({ where: { id: b.id }, data: { images: (await images(a.id))[0] ? [(await images(a.id))[0]] : [] } }); // b shares the first file (as a duplicate would)
  await removeProductImage(t.db, actor, a.id, { index: 0 });
  assert.equal(await t.db.mediaFile.count({ where: { id: first.mediaId } }), 1, "still used by the other product");
  assert.deepEqual((await images(a.id)).map((i) => i.role), ["primary"]);
  await removeProductImage(t.db, actor, b.id, { index: 0 });
  assert.equal(await t.db.mediaFile.count({ where: { id: first.mediaId } }), 0, "no product uses it any more");
  await assert.rejects(removeProductImage(t.db, actor, a.id, { index: 9 }), (e) => e instanceof AdminRuleError && e.code === "not_found");
  assert.equal(mediaIdOf("/media/abc"), null);
});

test("a product holds at most 10 images, and an unknown product is not found", async () => {
  const v = await createVariant(t.db, { key: "img5" });
  for (let i = 0; i < MAX_IMAGES_PER_PRODUCT; i++) await addProductImage(t.db, actor, v.id, base(), { canApprove: false });
  await assert.rejects(addProductImage(t.db, actor, v.id, base(), { canApprove: false }), (e) => e instanceof AdminRuleError && e.code === "conflict");
  assert.equal(await t.db.mediaFile.count(), MAX_IMAGES_PER_PRODUCT);
  await assert.rejects(addProductImage(t.db, actor, "cknonexistent00000000000", base(), { canApprove: false }), (e) => e instanceof AdminRuleError && e.code === "not_found");
});
