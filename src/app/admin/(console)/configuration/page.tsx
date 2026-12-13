import { headers } from "next/headers";
import { Suspense } from "react";
import { diagnoseClientAddress, type ProxyDiagnosis } from "@/server/rateLimit";
import { Badge, KV, Notice, PageHead, Panel, TableSkeleton, type Tone } from "@/components/admin/ui";
import { humanize } from "@/lib/admin/format";
import * as q from "@/server/admin/queries";
import { guard } from "../_lib/guard";

export const metadata = { title: "Configuration" };

const stateBadge = (s: string) => {
  const tone: Tone = s === "configured" ? "success" : s === "invalid" ? "danger" : "neutral";
  return <Badge tone={tone}>{humanize(s)}</Badge>;
};

export default function ConfigurationPage() {
  return (
    <>
      <PageHead title="Configuration" description="What this deployment is set up to do. Only states are shown: a secret’s value is never read into this page. Everything here is controlled by the deployment’s environment, not by this application." />
      <Suspense fallback={<TableSkeleton rows={6} label="Loading configuration" />}>
        <Content />
      </Suspense>
    </>
  );
}

const PROXY_VERDICT: Record<ProxyDiagnosis["verdict"], { tone: "success" | "danger" | "info"; text: string }> = {
  matches_platform: { tone: "success", text: "The address used for rate limiting equals the host's own client address: TRUSTED_PROXY_HOPS is right for this host." },
  differs_from_platform: { tone: "danger", text: "The address used for rate limiting is NOT your address as the host sees it. Adjust TRUSTED_PROXY_HOPS (docs/NETLIFY.md, section 8) and redeploy." },
  no_platform_header: { tone: "info", text: "This host sends no client-address header to compare with. Confirm the address below is yours (for example against a 'what is my IP' page)." },
  no_forwarded_header: { tone: "info", text: "No X-Forwarded-For header arrived: the app is reached without a proxy (local development), so rate limiting sees the connection itself." },
};

/** Read-only: how the rate limiter sees THIS administrator's request, for checking TRUSTED_PROXY_HOPS on a deploy. Shows only the viewer's own address. */
async function ProxyPanel() {
  const d = diagnoseClientAddress(await headers(), process.env);
  const v = PROXY_VERDICT[d.verdict];
  return (
    <Panel title="Client address seen by rate limiting">
      <Notice tone={v.tone}>{v.text}</Notice>
      <KV
        columns={2}
        items={[
          { label: "TRUSTED_PROXY_HOPS in effect", value: d.hops },
          { label: "X-Forwarded-For entries received", value: d.forwardedEntries },
          { label: "Address used (yours)", value: <span className="font-mono text-xs">{d.chosen}</span> },
          { label: "Host's client address header", value: d.platformClientIp ? <span className="font-mono text-xs">{d.platformClientIp}</span> : "Not sent" },
        ]}
      />
    </Panel>
  );
}

async function Content() {
  return guard("settings:read", async (ctx) => {
    const c = await q.configuration(ctx);
    return (
      <div className="space-y-4">
        <Notice tone={c.commerce.enabled ? "warning" : "info"} title={c.commerce.enabled ? "Commerce is on" : "Commerce is off"}>
          The commerce switch is a deployment setting (<code className="font-mono text-xs">COMMERCE_ENABLED</code>) and is read-only here on purpose. Turning ordering on is a release decision that needs a payment provider, tax rules and supplier agreements, so it is made in the environment and restarted, not from a button.
        </Notice>
        <Panel title="Before real orders are taken" flush>
          <p className="px-4 pt-3 text-xs text-fg-muted">
            Every line says what is missing and where to set it. This list shows only whether something is present: it never supplies company details, legal wording, tax rates or credentials, and it does not switch ordering on or off.
            {c.readiness.requiredReady ? " Every required item is ready." : ` ${c.readiness.requiredOpen} required item${c.readiness.requiredOpen === 1 ? " is" : "s are"} not ready.`}
          </p>
          <ul className="divide-y divide-line">
            {c.readiness.items.map((x) => (
              <li key={x.id} className="grid gap-1 px-4 py-3 sm:grid-cols-[220px_minmax(0,1fr)] sm:gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={x.state === "ready" ? "success" : x.state === "attention" ? "warning" : "danger"}>{x.state === "ready" ? "Ready" : x.state === "attention" ? "Check" : "Missing"}</Badge>
                  <span className="text-[13px] font-medium">{x.label}</span>
                  {!x.required && <span className="text-[11px] text-fg-muted">advice</span>}
                </div>
                <div className="text-[13px]">
                  <p>{x.detail}</p>
                  <p className="text-xs text-fg-muted">Set in: {x.where}</p>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
        <ProxyPanel />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel title="Commerce">
            <KV
              columns={1}
              items={[
                { label: "Requested by the environment", value: c.commerce.requested ? "Yes" : "No" },
                { label: "In effect", value: <Badge tone={c.commerce.enabled ? "warning" : "neutral"}>{c.commerce.enabled ? "On" : "Off"}</Badge> },
                { label: "Missing requirements", value: c.commerce.problems.length ? <ul className="list-disc pl-4">{c.commerce.problems.map((p) => <li key={p}>{p}</li>)}</ul> : c.commerce.requested ? "None" : "Not applicable while it is off" },
              ]}
            />
          </Panel>
          <Panel title="Payments">
            <KV
              columns={1}
              items={[
                { label: "Offered at checkout", value: c.payment.providers.length ? c.payment.providers.join(", ") : "None selected" },
                { label: "Provider connection", value: <Badge tone={c.payment.providerImplementation === "stripe_live" ? "warning" : c.payment.providerImplementation === "not_connected" ? "neutral" : "info"}>{{ stripe_live: "Stripe, LIVE keys (real money)", stripe_test: "Stripe, test mode", fake: "Development fake (no money)", not_connected: "Not connected" }[c.payment.providerImplementation]}</Badge> },
                { label: "API credentials", value: stateBadge(c.payment.credentials) },
                { label: "Webhook secret", value: stateBadge(c.payment.webhookSecret) },
                { label: "PayPal", value: c.payment.paypal.listed || c.payment.paypal.implementation !== "not_connected" ? <Badge tone={c.payment.paypal.implementation === "paypal_live" ? "warning" : c.payment.paypal.implementation === "not_connected" ? "danger" : "info"}>{{ paypal_live: "PayPal, LIVE (real money)", paypal_sandbox: "PayPal, sandbox", not_connected: "Not connected" }[c.payment.paypal.implementation]}{c.payment.paypal.listed ? "" : " (not offered)"}</Badge> : "Not offered" },
              ]}
            />
            <p className="mt-3 text-xs text-fg-muted">Stripe (card) and PayPal are built in; PAYMENT_PROVIDERS lists which are offered at checkout. Both have been tested here only against stubbed provider APIs: a Stripe test-mode run and a PayPal sandbox run are still required before live credentials (docs/PAYMENTS-STRIPE.md, docs/PAYMENTS-PAYPAL.md).</p>
          </Panel>
          <Panel title="Platform">
            <KV
              columns={1}
              items={[
                { label: "Environment", value: <span className="font-mono text-xs">{c.environment}</span> },
                { label: "Site address", value: c.siteUrl ?? <Badge tone="danger">Not set</Badge> },
                { label: "Database", value: !c.database.configured ? <Badge tone="danger">Not configured</Badge> : c.database.reachable ? <Badge tone="success">Reachable</Badge> : <Badge tone="danger">Unreachable</Badge> },
                { label: "Session cookies", value: c.sessions.secureCookies ? "Secure (HTTPS only)" : "Not secure: development only" },
              ]}
            />
          </Panel>
          <Panel title="Services">
            <KV
              columns={1}
              items={[
                { label: "Tax rules", value: stateBadge(c.tax.rules) },
                { label: "Licence key encryption", value: stateBadge(c.encryption.licenceKeyEncryption) },
                { label: "Email delivery", value: <Badge tone={c.email.delivery === "smtp" ? "success" : "neutral"}>{c.email.delivery === "smtp" ? "SMTP (real delivery)" : c.email.delivery === "development_outbox" ? "Development outbox only" : "Not connected"}</Badge> },
                { label: "Operator alert emails", value: <>{stateBadge(c.operatorAlerts.recipients)}{c.operatorAlerts.count > 0 && <span className="ml-2 text-xs text-fg-muted">{c.operatorAlerts.count} recipient{c.operatorAlerts.count === 1 ? "" : "s"}</span>}</> },
              ]}
            />
          </Panel>
        </div>
      </div>
    );
  });
}
