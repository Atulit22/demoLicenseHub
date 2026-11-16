import { getDb } from "@/server/db/prisma";
import { authenticateRequest } from "@/server/auth/authenticate";
import { MEDIA_PATH_RE, mediaPath, postgresImageStore } from "@/server/media/images";
import { loadConfig } from "@/server/commerce/config";

// GET /media/<id>: a product image uploaded in Admin > Products.
//   - Public only while a product lists it with its rights recorded as "authorized": an unverified or orphaned file answers 404 to customers
//     (the file may be one nobody is cleared to show), and 404 again the moment the rights are withdrawn.
//   - A signed-in administrator can always preview it (that is how an upload is reviewed before its rights are recorded), never cached.
//   - Bytes never change for an id, so the ETag is the SHA-256 and a revalidation answers 304; public copies live for an hour so a withdrawal
//     takes effect quickly.
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  if (!MEDIA_PATH_RE.test(mediaPath(id))) return new Response("Not found", { status: 404 });
  const db = getDb();
  try {
    const shown = await db.$queryRaw<{ one: number }[]>`
      SELECT 1 AS one FROM "ProductVariant" v, jsonb_array_elements(v.images) e
      WHERE e->>'localPath' = ${mediaPath(id)} AND e->>'rights' = 'authorized' LIMIT 1`;
    let preview = false;
    if (shown.length === 0) {
      const config = loadConfig(process.env);
      const session = await authenticateRequest(request, "admin", { db: async () => db, now: () => new Date(), secureCookies: config.secureCookies });
      if (session?.kind !== "admin") return new Response("Not found", { status: 404, headers: { "Cache-Control": "public, max-age=60" } });
      preview = true;
    }
    const file = await postgresImageStore.get(db, id);
    if (!file) return new Response("Not found", { status: 404, headers: { "Cache-Control": "public, max-age=60" } });
    const etag = `"${file.sha256}"`;
    const headers = {
      "Content-Type": file.contentType,
      ETag: etag,
      "Cache-Control": preview ? "private, no-store" : "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    };
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(file.data as unknown as BodyInit, { status: 200, headers: { ...headers, "Content-Length": String(file.byteSize) } });
  } catch {
    return new Response("Unavailable", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
