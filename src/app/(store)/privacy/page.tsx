import { PageHeader } from "@/components/layout/PageHeader";
import { LEGAL_PAGES, privacyPublished } from "@/lib/legal";
import { site } from "@/lib/site";

// The Privacy notice. The approved wording lives in src/lib/legal.ts (LEGAL_PAGES); until it is supplied this page says so plainly and
// shows only technical facts about what the site stores, which are statements about the code and not legal text.
export const metadata = { title: "Privacy notice", description: "The privacy notice for Tresbizz: how personal data is handled when you browse, register and order.", alternates: { canonical: "/privacy" } };

export default function PrivacyPage() {
  return (
    <div className="store-container max-w-3xl pb-16">
      <PageHeader title="Privacy notice">How {site.name} handles personal data.</PageHeader>
      {privacyPublished() ? (
        <section className="space-y-4 py-8 text-sm leading-relaxed text-fg-muted">
          {LEGAL_PAGES.privacyNotice.map((paragraph, i) => (
            <p key={i}>{paragraph}</p>
          ))}
          <p className="pt-4 text-xs">Version {LEGAL_PAGES.privacyVersion}</p>
        </section>
      ) : (
        <section className="py-8">
          <p className="rounded-store-sm border border-line bg-surface-muted px-4 py-3 text-sm text-fg-muted" role="status">
            Our full Privacy notice has not been published yet. Please check back before creating an account or placing an order.
          </p>
        </section>
      )}
      <section className="space-y-3 border-t border-line py-8 text-sm leading-relaxed text-fg-muted" aria-labelledby="stores">
        <h2 id="stores" className="text-lg font-semibold tracking-tight text-fg">
          What this site stores on your device
        </h2>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>A sign-in cookie, only after you sign in. It is HttpOnly (page scripts cannot read it) and is removed when you sign out.</li>
          <li>Your basket, saved products and compare list are kept in this browser&apos;s local storage so they are still there on your next visit. When you check out, your basket is sent to our server to create your order.</li>
          <li>This site does not use analytics or advertising cookies, and loads no third-party scripts.</li>
        </ul>
      </section>
    </div>
  );
}
