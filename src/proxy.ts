import { NextResponse, type NextRequest } from "next/server";
import { cookieName } from "@/server/auth/cookies";
import { loadConfig } from "@/server/commerce/config";

// 1. A permanent redirect for one retired storefront listing URL. 2. An optimistic gate for the administration pages: a request for /admin/* without an administrator session cookie is
// redirected to the sign-in page before any page code runs. It looks at the cookie's PRESENCE only; it is not the
// authorization. Every admin page and every /api/admin endpoint validates the session against the database and
// checks the permission itself, so a forged or stale cookie gets through this file and is refused there.
/** Administration pages a visitor with no session must reach: sign-in, and the three that are opened from an emailed or handed-over link. Each checks its own credential. */
const PUBLIC_ADMIN_PAGES = new Set(["/admin/login", "/admin/forgot-password", "/admin/reset-password", "/admin/accept-invite"]);

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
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

export const config = { matcher: ["/admin", "/admin/:path*", "/products"] };
