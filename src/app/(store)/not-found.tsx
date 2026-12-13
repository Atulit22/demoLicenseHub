import { ButtonLink } from "@/components/ui/Button";

export const metadata = { title: "Page not found", robots: { index: false, follow: true } };

export default function NotFound() {
  return (
    <div className="store-container max-w-2xl py-16 sm:py-24">
      <p className="font-mono text-xs tracking-[0.08em] text-fg-subtle">404</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="mt-3 text-fg-muted">We could not find that page or product. It may have moved, or the address may be mistyped.</p>
      <div className="mt-8 flex flex-wrap gap-3">
        <ButtonLink href="/products" size="lg">Browse software</ButtonLink>
        <ButtonLink href="/" variant="outline" size="lg">Back to home</ButtonLink>
      </div>
    </div>
  );
}
