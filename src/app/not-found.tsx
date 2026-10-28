import Link from "next/link";
import { site } from "@/lib/site";

export const metadata = { title: "Page not found" };

/** Unmatched addresses anywhere in the app. A product that does not exist is answered by (store)/not-found.tsx, inside the store's header. */
export default function NotFound() {
  return (
    <main className="store-container max-w-2xl py-16 sm:py-24">
      <p className="font-mono text-xs tracking-[0.08em] text-fg-subtle">404</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="mt-3 text-fg-muted">We could not find that page. It may have moved, or the address may be mistyped.</p>
      <p className="mt-8">
        <Link href="/" className="text-primary hover:underline">Back to {site.brand}</Link>
      </p>
    </main>
  );
}
