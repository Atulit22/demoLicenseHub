import { NextResponse, type NextRequest } from "next/server";
import { cookieName } from "@/server/auth/cookies";
import { loadConfig } from "@/server/commerce/config";
import { parseProductPath } from "@/lib/productPath";
import { TtlCache } from "@/lib/ttlCache";
import { getDb } from "@/server/db/prisma";
import { productSlugExists } from "@/server/repositories/productSlugExists";

// 1. A permanent redirect for one retired storefront listing URL. 2. An optimistic gate for the administration pages: a request for /admin/* without an administrator session cookie is
// redirected to the sign-in page before any page code runs. It looks at the cookie's PRESENCE only; it is not the
// authorization. Every admin page and every /api/admin endpoint validates the session against the database and
// checks the permission itself, so a forged or stale cookie gets through this file and is refused there.
/** Administration pages a visitor with no session must reach: sign-in, and the three that are opened from an emailed or handed-over link. Each checks its own credential. */
const PUBLIC_ADMIN_PAGES = new Set(["/admin/login", "/admin/forgot-password", "/admin/reset-password", "/admin/accept-invite"]);

// 3. A real HTTP 404 for a product page that does not exist. The page streams from inside <Suspense>, so its own notFound() can only render the
// "not found" page with status 200 (a soft 404). Next's documented fix is to check the slug here, before anything streams. The check is one indexed
// lookup that shares its visibility rule with the catalogue (repositories/productSlugExists.ts). It FAILS OPEN: if the database cannot be reached the
// request carries on to the page, which still renders its own not-found page, so a database problem never turns a real product into a 404.
const NOT_FOUND_PATH = "/__product-not-found"; // matches no route: the site's branded not-found page, with status 404

// Only "this slug exists" is remembered, and only briefly (SLUG_EXISTS_TTL_MS): a popular product page then costs no query per visit. An absent slug is
// never cached, so a product published a moment ago is reachable at once and a 404 can never outlive the product's creation. The price is that a product
// hidden by an administrator keeps its URL answering 200 (rendering the branded not-found content) for up to the TTL, per instance.
const SLUG_EXISTS_TTL_MS = 20_000;
const slugExists = new TtlCache<true>(SLUG_EXISTS_TTL_MS, 2000);

async function unknownProductSlug(path: ReturnType<typeof parseProductPath>): Promise<boolean> {
  if (path.kind === "malformed") return true; // an escape that is not valid UTF-8 cannot name a product
  if (path.kind !== "slug") return false;
  try {
    if (slugExists.get(path.slug)) return false;
    const exists = await productSlugExists(getDb(), path.slug);
    if (exists) slugExists.set(path.slug, true);
    return !exists;
  } catch {
    return false;
  }
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const productPath = parseProductPath(pathname);
  if (await unknownProductSlug(productPath)) return NextResponse.rewrite(new URL(NOT_FOUND_PATH, request.url), { status: 404 });
  if (productPath.kind !== "none") return NextResponse.next();
  // Legacy storefront listing link: the Windows subcategory of Operating Systems became its own "windows" category.
  if (pathname === "/products" && request.nextUrl.searchParams.get("subcategory") === "windows-client") {
    return NextResponse.redirect(new URL("/products?category=windows", request.url), 308);
  }
  if (pathname === "/products" || PUBLIC_ADMIN_PAGES.has(pathname)) return NextResponse.next();
  const secure = loadConfig(process.env).secureCookies;
  if (request.cookies.has(cookieName("admin", secure))) return NextResponse.next();
  const login = new URL("/admin/login", request.url);
  if (pathname !== "/admin") login.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(login);
}

export const config = { matcher: ["/admin", "/admin/:path*", "/products", "/products/:slug"] };
