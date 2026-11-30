// Which product page, if any, a request path names. Pure, so the proxy's 404 decision (src/proxy.ts) can be unit-tested without a server.
//   /products/<slug>      -> { kind: "slug", slug }     (percent-escapes decoded once)
//   /products/%E0%A4%A    -> { kind: "malformed" }      (an escape that is not valid UTF-8 cannot name a product)
//   anything else         -> { kind: "none" }           (not a product page: the proxy leaves it alone)

export type ProductPath = { kind: "none" } | { kind: "malformed" } | { kind: "slug"; slug: string };

const PRODUCT_PAGE = /^\/products\/([^/]+)$/;

export function parseProductPath(pathname: string): ProductPath {
  const m = PRODUCT_PAGE.exec(pathname);
  if (!m) return { kind: "none" };
  try {
    return { kind: "slug", slug: decodeURIComponent(m[1]) };
  } catch {
    return { kind: "malformed" };
  }
}
