import { STORE_CURRENCY } from "@/lib/currency";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/layout/PageHeader";
import { AVAILABILITY_TEXT, LICENCE_TYPE_LABEL, REGION_NAME } from "@/lib/format";
import { site } from "@/lib/site";
import { LICENCE_TYPES, REGIONS, type AvailabilityStatus } from "@/types/catalogue";

export const metadata = { title: "Help centre", description: "How software licences work: licence types, regions, availability, delivery of keys after payment, and how to get help.", alternates: { canonical: "/help" } };

const LICENCE_HELP: Record<(typeof LICENCE_TYPES)[number], string> = {
  subscription: "Runs for a fixed term, such as one year, and must be renewed to keep using the software.",
  perpetual: "Has no expiry date. The version you buy remains yours to use.",
  "second-hand": "A perpetual licence that was previously held by another owner. The listing states what is included.",
};

const AVAILABILITY_HELP: Record<AvailabilityStatus, string> = {
  "in-stock": "Available to buy.",
  "low-stock": "Available to buy, with limited remaining supply.",
  "out-of-stock": "Not available right now, so it cannot be added to the basket.",
  unavailable: "Withdrawn or restricted, so it cannot be added to the basket.",
  unknown: "Availability has not been confirmed, so it cannot be added to the basket.",
};

function Block({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 border-b border-line py-8 last:border-b-0">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <div className="mt-3 space-y-3 text-sm text-fg-muted">{children}</div>
    </section>
  );
}

function Terms({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="divide-y divide-line rounded-store border border-line bg-surface">
      {rows.map(([term, text]) => (
        <div key={term} className="grid gap-1 px-4 py-3 sm:grid-cols-[14rem_1fr] sm:gap-4">
          <dt className="font-medium text-fg">{term}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function HelpPage() {
  return (
    <div className="store-container max-w-4xl pb-16">
      <PageHeader title="Help centre">How to read a {site.name} listing: licence types, regions, availability and prices.</PageHeader>
      <Block id="licence-types" title="Licence types">
        <p>Every listing states its licence type, term, and the number of devices and users it covers. When the supplier has not said, the listing says so instead of guessing.</p>
        <Terms rows={LICENCE_TYPES.map((t) => [LICENCE_TYPE_LABEL[t], LICENCE_HELP[t]])} />
      </Block>
      <Block id="regions" title="Regions">
        <p>A region is where a licence can be activated. Check that it matches where you will use the software before you buy.</p>
        <Terms rows={REGIONS.map((r) => [`${r} · ${REGION_NAME[r]}`, r === "WW" ? "Can be activated anywhere." : `Can be activated in ${REGION_NAME[r]}.`])} />
      </Block>
      <Block id="availability" title="Availability">
        <Terms rows={(Object.keys(AVAILABILITY_TEXT) as AvailabilityStatus[]).map((s) => [AVAILABILITY_TEXT[s], AVAILABILITY_HELP[s]])} />
      </Block>
      <Block id="prices" title="Prices and VAT">
        <p>Prices are shown in {STORE_CURRENCY} and exclude VAT. {site.vatNote}.</p>
        <p>Some products are listed for reference before {site.name} has confirmed supply or a price. They show no price and cannot be added to the basket. A publisher’s own list price, where one is shown, is labelled as such and is not a {site.name} offer.</p>
      </Block>
      <Block id="lists" title="Basket, saved products and compare">
        <p>Your basket, saved products and comparison are kept in this browser on this device, so they are not shared between devices. Orders, licence keys, invoices and support requests belong to your account and are available wherever you sign in.</p>
      </Block>
      <Block id="after-purchase" title="After you buy">
        <p>When your payment is confirmed, your licence key is ready in your account under <Link href="/account/orders" className="font-medium text-primary hover:underline">Orders</Link>: open the order and choose &ldquo;Show licence key&rdquo;. A key is shown only to you, when you ask for it, and is never sent by email. Paid orders also have an invoice to download there.</p>
        <p>If a key does not work, open the order, show the key and choose &ldquo;This key does not work&rdquo;. That sends a report to our team, which reviews it and answers you under <Link href="/account/support" className="font-medium text-primary hover:underline">Support requests</Link>. For anything else, including a refund request, use &ldquo;Get help&rdquo; on the order or <Link href="/account/support/new" className="font-medium text-primary hover:underline">open a support request</Link>.</p>
      </Block>
    </div>
  );
}
