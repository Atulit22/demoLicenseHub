import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ShieldAlert } from "lucide-react";
import { cx } from "@/lib/cx";
import { queryString, type Params } from "@/lib/admin/url";
import { humanize, rangeText } from "@/lib/admin/format";

// Building blocks of the administration screens. Server-safe (no state, no browser APIs), compact and low-ornament:
// hairline borders, small square corners, no shadows, and colour only where it carries a meaning (status).

// ---------- page structure ----------

export function PageHead({ title, description, actions, back }: { title: string; description?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {back && (
          <Link href={back.href} className="mb-1 inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg hover:underline">
            <ChevronLeft className="size-3.5" aria-hidden />
            {back.label}
          </Link>
        )}
        <h1 className="text-xl font-semibold tracking-tight text-fg">{title}</h1>
        {description && <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Panel({ title, description, actions, children, flush, id, className }: { title?: string; description?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean; id?: string; className?: string }) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={title ? headingId : undefined} className={cx("rounded-store border border-line bg-surface", className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <div className="min-w-0">
            {title && <h2 id={headingId} className="text-[13px] font-semibold text-fg">{title}</h2>}
            {description && <p className="mt-0.5 text-xs text-fg-muted">{description}</p>}
          </div>
          {actions}
        </header>
      )}
      <div className={flush ? "" : "p-4"}>{children}</div>
    </section>
  );
}

/** One headline figure. `value` null renders "No data yet" rather than a zero that would pass for a measurement. */
export function StatCard({ label, value, note, href }: { label: string; value: ReactNode | null; note?: ReactNode; href?: string }) {
  // A <dl> may only contain <dt>/<dd> (optionally grouped in a <div>): the link goes inside <dt>, the note inside <dd>.
  const labelClass = "text-[11px] font-medium uppercase tracking-wide text-fg-muted";
  return (
    <div className="rounded-store border border-line bg-surface p-4">
      <dl>
        <div>
          <dt className={labelClass}>{href ? <Link href={href} className="hover:underline">{label}</Link> : label}</dt>
          <dd className={cx("mt-1 tabular-nums", value === null ? "text-sm text-fg-subtle" : "text-2xl font-semibold text-fg")}>{value === null ? "No data yet" : value}</dd>
          {note && <dd className="mt-0.5 text-xs text-fg-muted">{note}</dd>}
        </div>
      </dl>
    </div>
  );
}

// ---------- badges ----------

export type Tone = "neutral" | "success" | "warning" | "danger" | "info" | "brand";
const TONES: Record<Tone, string> = {
  neutral: "border-line bg-surface-muted text-fg-muted",
  success: "border-success/30 bg-success-soft text-success",
  warning: "border-warning/30 bg-warning-soft text-warning",
  danger: "border-danger/30 bg-danger-soft text-danger",
  info: "border-info/30 bg-info-soft text-info",
  brand: "border-action/40 bg-action-soft text-action-ink",
};

export function Badge({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={cx("inline-flex items-center whitespace-nowrap rounded-store-sm border px-1.5 py-px text-[11px] font-medium leading-4", TONES[tone])}>
      {children}
    </span>
  );
}

const STATUS_TONE: Record<string, Tone> = {
  // product lifecycle
  active: "success", draft: "neutral", pending_review: "warning", inactive: "neutral", discontinued: "danger",
  // origin
  commercial: "info", reference: "neutral",
  // availability
  in_stock: "success", low_stock: "warning", out_of_stock: "danger", unavailable: "danger", unknown: "neutral",
  // price
  priced: "success", "reference-only": "warning", unpriced: "neutral",
  // customers, suppliers, admins
  critical: "danger", warning: "warning", open: "warning", resolved: "success",
  succeeded: "success", running: "info", sending: "info", sent: "success", dead: "danger",
  suspended: "warning", deleted: "danger", disabled: "danger", super_admin: "brand", admin: "neutral",
  // mapping and authorisation
  mapped: "success", unmapped: "neutral", rejected: "danger", authorised: "success", agreement_missing: "warning", supplier_inactive: "warning", not_mapped: "neutral", not_commercial: "neutral",
  // orders, payments, fulfilment
  pending: "warning", payment_pending: "warning", paid: "success", processing: "info", fulfilled: "success", completed: "success", cancelled: "neutral", refunded: "neutral", partially_refunded: "neutral", failed: "danger",
  unpaid: "neutral", authorized: "info", unfulfilled: "neutral",
  // licences
  available: "success", reserved: "warning", assigned: "info", delivered: "success", revoked: "danger", invalid: "danger",
  // readiness
  ready: "success",
};

export function StatusBadge({ value, label }: { value: string; label?: string }) {
  return <Badge tone={STATUS_TONE[value] ?? "neutral"}>{label ?? humanize(value)}</Badge>;
}

export const READINESS_TEXT: Record<string, string> = {
  ready: "Ready",
  commerce_disabled: "Commerce off",
  not_active: "Not active",
  reference_only: "Reference only",
  resale_not_authorised: "No resale authorisation",
  no_selling_price: "No selling price",
  not_a_licensehub_price: "Not a Tresbizz price",
  unavailable: "Unavailable",
  out_of_stock: "Out of stock",
};

export const AUTHORISATION_TEXT: Record<string, string> = {
  authorised: "Authorised",
  agreement_missing: "Agreement not confirmed",
  supplier_inactive: "Supplier inactive",
  not_mapped: "Not mapped",
  rejected: "Rejected",
  not_commercial: "Reference product",
};

export function Readiness({ value }: { value: string }) {
  return (
    <Badge tone={value === "ready" ? "success" : "neutral"} title="The first rule that stops this product being sold, evaluated as if commerce were switched on.">
      {READINESS_TEXT[value] ?? humanize(value)}
    </Badge>
  );
}

// ---------- messages ----------

export function Notice({ tone = "info", title, children }: { tone?: "info" | "warning" | "danger" | "success"; title?: string; children: ReactNode }) {
  const t = { info: "border-info/30 bg-info-soft", warning: "border-warning/30 bg-warning-soft", danger: "border-danger/30 bg-danger-soft", success: "border-success/30 bg-success-soft" }[tone];
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cx("rounded-store-sm border px-3 py-2 text-[13px] text-fg", t)}>
      {title && <p className="font-semibold">{title}</p>}
      <div className={title ? "mt-0.5 text-fg-muted" : ""}>{children}</div>
    </div>
  );
}

/** An empty list that says what it means and what to do next. Never padded with sample rows. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="px-6 py-10 text-center">
      <p className="text-sm font-medium text-fg">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-md text-[13px] leading-relaxed text-fg-muted">{children}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

/** Shown in place of a page the signed-in administrator's role does not allow. The server has already refused the data. */
export function Denied({ permission }: { permission?: string }) {
  return (
    <div role="alert" className="mx-auto mt-10 max-w-lg rounded-store border border-line bg-surface p-6 text-center">
      <ShieldAlert className="mx-auto size-6 text-warning" aria-hidden />
      <h1 className="mt-3 text-base font-semibold">You do not have access to this</h1>
      <p className="mt-1 text-[13px] text-fg-muted">
        Your role does not include this area{permission ? <> (needs <code className="font-mono text-xs">{permission}</code>)</> : null}. Ask a super administrator if you believe you should have it.
      </p>
      <Link href="/admin" className="mt-4 inline-block text-[13px] text-primary hover:underline">Back to the dashboard</Link>
    </div>
  );
}

// ---------- tables ----------

/** Horizontal scroll on narrow screens; focusable so a keyboard user can scroll it. */
export function TableWrap({ label, children }: { label: string; children: ReactNode }) {
  return (
    // `relative` matters: the visually hidden text in a table (sr-only is position:absolute: the "Actions" column header, a caption) must be
    // positioned against THIS box. Without a positioned ancestor it escapes the scroll container and stretches the whole page sideways
    // (/admin/products scrolled 1250px at 390px wide, /admin/inventory 690px).
    <div role="region" aria-label={label} tabIndex={0} className="relative overflow-x-auto focus-visible:outline-offset-[-2px]">
      {children}
    </div>
  );
}

export const tableClass = "w-full min-w-max border-collapse text-[13px]";
export const thClass = "whitespace-nowrap border-b border-line bg-surface-muted px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-fg-muted";
export const tdClass = "border-b border-line px-3 py-2 align-top";
export const trClass = "hover:bg-surface-muted/60 last:[&>td]:border-b-0";

export function Th({ children, align, className }: { children?: ReactNode; align?: "right"; className?: string }) {
  return (
    <th scope="col" className={cx(thClass, align === "right" && "text-right", className)}>
      {children}
    </th>
  );
}
export function Td({ children, align, className, mono }: { children?: ReactNode; align?: "right"; className?: string; mono?: boolean }) {
  return <td className={cx(tdClass, align === "right" && "text-right tabular-nums", mono && "font-mono text-xs", className)}>{children}</td>;
}

/** A column header that sorts the list by this column; the current direction is announced to assistive technology. */
export function SortTh({ label, sortKey, base, path, current, dir, align }: { label: string; sortKey: string; base: Params; path: string; current: string; dir: "asc" | "desc"; align?: "right" }) {
  const active = current === sortKey;
  const next = active && dir === "asc" ? "desc" : "asc";
  return (
    <th scope="col" aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"} className={cx(thClass, align === "right" && "text-right")}>
      <Link href={`${path}${queryString(base, { sort: sortKey, dir: next, page: undefined })}`} className="inline-flex items-center gap-1 hover:text-fg">
        {label}
        {active && (dir === "asc" ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
      </Link>
    </th>
  );
}

export function Pager({ path, params, page, pageCount, pageSize, shown, total }: { path: string; params: Params; page: number; pageCount: number; pageSize: number; shown: number; total: number }) {
  const link = (p: number) => `${path}${queryString(params, { page: p === 1 ? undefined : p })}`;
  const btn = "inline-flex h-8 items-center gap-1 rounded-store-sm border border-line-strong bg-surface px-2.5 text-xs font-medium text-fg hover:bg-surface-muted";
  const off = "inline-flex h-8 items-center gap-1 rounded-store-sm border border-line px-2.5 text-xs text-fg-subtle";
  return (
    <nav aria-label="Pagination" className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2">
      <p className="text-xs text-fg-muted" aria-live="polite">{rangeText(page, pageSize, shown, total)}</p>
      <div className="flex items-center gap-2">
        <span className="text-xs text-fg-muted">Page {page} of {pageCount}</span>
        {page > 1 ? (
          <Link href={link(page - 1)} rel="prev" className={btn}><ChevronLeft className="size-3.5" aria-hidden />Previous</Link>
        ) : (
          <span aria-disabled="true" className={off}><ChevronLeft className="size-3.5" aria-hidden />Previous</span>
        )}
        {page < pageCount ? (
          <Link href={link(page + 1)} rel="next" className={btn}>Next<ChevronRight className="size-3.5" aria-hidden /></Link>
        ) : (
          <span aria-disabled="true" className={off}>Next<ChevronRight className="size-3.5" aria-hidden /></span>
        )}
      </div>
    </nav>
  );
}

// ---------- filters (plain GET forms: they work without JavaScript and keep the URL shareable) ----------

const control = "h-8 rounded-store-sm border border-line-strong bg-surface px-2 text-[13px] text-fg placeholder:text-fg-subtle";

export function FilterForm({ action, children, active, keep }: { action: string; children: ReactNode; active: boolean; keep?: Record<string, string | undefined> }) {
  return (
    <form method="get" action={action} role="search" className="flex flex-wrap items-end gap-x-3 gap-y-2 border-b border-line bg-surface-muted/50 px-3 py-2.5">
      {Object.entries(keep ?? {}).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
      {children}
      <div className="flex items-center gap-2">
        <button type="submit" className="h-8 rounded-store-sm bg-fg px-3 text-xs font-medium text-bg hover:bg-fg/85">Apply</button>
        {active && <Link href={action} className="text-xs text-primary hover:underline">Clear filters</Link>}
      </div>
    </form>
  );
}

export function SearchField({ name = "q", label = "Search", defaultValue, placeholder }: { name?: string; label?: string; defaultValue?: string; placeholder?: string }) {
  return (
    <label className="flex flex-col gap-1 text-[11px] font-medium text-fg-muted">
      {label}
      <input type="search" name={name} defaultValue={defaultValue} placeholder={placeholder} maxLength={100} className={cx(control, "w-56")} />
    </label>
  );
}

export function SelectField({ name, label, value, options, any = "All" }: { name: string; label: string; value?: string; options: readonly { value: string; label: string }[]; any?: string }) {
  return (
    <label className="flex flex-col gap-1 text-[11px] font-medium text-fg-muted">
      {label}
      <select name={name} defaultValue={value ?? ""} className={cx(control, "max-w-48")}>
        <option value="">{any}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  );
}

export function DateField({ name, label, value }: { name: string; label: string; value?: string }) {
  return (
    <label className="flex flex-col gap-1 text-[11px] font-medium text-fg-muted">
      {label}
      <input type="date" name={name} defaultValue={value} className={control} />
    </label>
  );
}

export const opts = (values: readonly string[]) => values.map((v) => ({ value: v, label: humanize(v) }));

// ---------- detail layout ----------

export function KV({ items, columns = 2 }: { items: { label: string; value: ReactNode; wide?: boolean }[]; columns?: 1 | 2 | 3 }) {
  return (
    <dl className={cx("grid gap-x-8 gap-y-3 text-[13px]", columns === 1 ? "grid-cols-1" : columns === 2 ? "sm:grid-cols-2" : "sm:grid-cols-2 xl:grid-cols-3")}>
      {items.map((i, n) => (
        // keyed by position as well as label: two items may legitimately share a label, and a duplicate key makes React warn and mis-render
        <div key={`${n}:${i.label}`} className={i.wide ? "sm:col-span-full" : undefined}>
          <dt className="text-[11px] font-medium uppercase tracking-wide text-fg-muted">{i.label}</dt>
          <dd className="mt-0.5 break-words text-fg">{i.value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A value that may legitimately be unknown: shown as an explicit "Not stated", never as a guess. */
export const NotStated = () => <span className="text-fg-subtle">Not stated</span>;

export function Mono({ children }: { children: ReactNode }) {
  return <span className="font-mono text-xs text-fg-muted">{children}</span>;
}

export function LinkCell({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} className="font-medium text-primary hover:underline">{children}</Link>;
}

// ---------- loading ----------

export function TableSkeleton({ rows = 8, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="rounded-store border border-line bg-surface">
      <span className="sr-only">{label}…</span>
      <div className="h-12 border-b border-line bg-surface-muted/50" />
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4 border-b border-line px-3 py-3 last:border-b-0" aria-hidden>
          <div className="h-3 w-1/4 animate-pulse rounded-sm bg-line" />
          <div className="h-3 w-1/6 animate-pulse rounded-sm bg-line" />
          <div className="h-3 w-1/5 animate-pulse rounded-sm bg-line" />
          <div className="ml-auto h-3 w-16 animate-pulse rounded-sm bg-line" />
        </div>
      ))}
    </div>
  );
}
