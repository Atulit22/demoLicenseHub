"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { adminCall, type AdminResult } from "@/lib/admin/client";
import { cx } from "@/lib/cx";

// Form primitives for the admin screens. Client-side checks are for convenience only: every field is validated again
// by the server, and a refusal from the server is shown here in words (role="alert"), never swallowed.

const control = "w-full rounded-store-sm border border-line-strong bg-surface px-2.5 text-[13px] text-fg placeholder:text-fg-subtle disabled:bg-surface-muted disabled:text-fg-muted aria-[invalid=true]:border-danger";

interface FieldShell {
  label: string;
  hint?: ReactNode;
  error?: string;
  className?: string;
}

function Shell({ id, label, hint, error, className, children }: FieldShell & { id: string; children: ReactNode }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-fg">{label}</label>
      {children}
      {hint && <p id={`${id}-hint`} className="mt-1 text-[11px] leading-snug text-fg-muted">{hint}</p>}
      {error && <p id={`${id}-error`} role="alert" className="mt-1 text-[11px] font-medium text-danger">{error}</p>}
    </div>
  );
}

const described = (id: string, hint: ReactNode, error?: string) => [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;

export function TextInput({ label, hint, error, className, ...props }: FieldShell & Omit<InputHTMLAttributes<HTMLInputElement>, "id">) {
  const id = useId();
  return (
    <Shell id={id} label={label} hint={hint} error={error} className={className}>
      <input id={id} className={cx(control, "h-9")} aria-invalid={error ? true : undefined} aria-describedby={described(id, hint, error)} {...props} />
    </Shell>
  );
}

export function TextArea({ label, hint, error, className, ...props }: FieldShell & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id">) {
  const id = useId();
  return (
    <Shell id={id} label={label} hint={hint} error={error} className={className}>
      <textarea id={id} className={cx(control, "py-2 leading-relaxed")} aria-invalid={error ? true : undefined} aria-describedby={described(id, hint, error)} {...props} />
    </Shell>
  );
}

export function SelectInput({ label, hint, error, className, options, ...props }: FieldShell & Omit<SelectHTMLAttributes<HTMLSelectElement>, "id"> & { options: readonly { value: string; label: string; disabled?: boolean }[] }) {
  const id = useId();
  return (
    <Shell id={id} label={label} hint={hint} error={error} className={className}>
      <select id={id} className={cx(control, "h-9")} aria-invalid={error ? true : undefined} aria-describedby={described(id, hint, error)} {...props}>
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>
        ))}
      </select>
    </Shell>
  );
}

export function Check({ label, hint, className, ...props }: { label: ReactNode; hint?: ReactNode; className?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "type">) {
  const id = useId();
  return (
    <div className={className}>
      <div className="flex items-start gap-2">
        <input id={id} type="checkbox" className="mt-0.5 size-4 rounded-sm border-line-strong accent-[var(--brand-trust-blue)]" aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
        <label htmlFor={id} className="text-[13px] text-fg">{label}</label>
      </div>
      {hint && <p id={`${id}-hint`} className="ml-6 mt-0.5 text-[11px] text-fg-muted">{hint}</p>}
    </div>
  );
}

// ---------- saving ----------

export type SaveState = { status: "idle" } | { status: "saving" } | { status: "saved"; message: string } | { status: "error"; messages: string[] };

/**
 * Runs a request and tracks its outcome. On success the server data on screen is refreshed (`router.refresh()`),
 * so what the page shows is always what the server holds, not what this component assumes was saved.
 */
export function useSaver() {
  const router = useRouter();
  const [state, setState] = useState<SaveState>({ status: "idle" });
  async function run<T>(request: () => Promise<AdminResult<T>>, o: { saved?: string; onSaved?: (data: T) => void; refresh?: boolean } = {}): Promise<boolean> {
    setState({ status: "saving" });
    const res = await request();
    if (!res.ok) {
      setState({ status: "error", messages: res.messages });
      return false;
    }
    setState({ status: "saved", message: o.saved ?? "Saved." });
    if (o.onSaved) o.onSaved(res.data);
    if (o.refresh !== false) router.refresh();
    return true;
  }
  return { state, run, reset: () => setState({ status: "idle" }), busy: state.status === "saving" };
}

export function SaveMessage({ state }: { state: SaveState }) {
  if (state.status === "error") {
    return (
      <div role="alert" className="rounded-store-sm border border-danger/40 bg-danger-soft px-3 py-2 text-[13px] text-fg">
        {state.messages.length === 1 ? state.messages[0] : <ul className="list-disc pl-4">{state.messages.map((m) => <li key={m}>{m}</li>)}</ul>}
      </div>
    );
  }
  if (state.status === "saved") {
    return <p role="status" className="text-[13px] font-medium text-success">{state.message}</p>;
  }
  return <span role="status" className="sr-only">{state.status === "saving" ? "Saving" : ""}</span>;
}

export function SubmitButton({ busy, children, tone = "primary", disabled }: { busy: boolean; children: ReactNode; tone?: "primary" | "danger"; disabled?: boolean }) {
  return (
    <button type="submit" disabled={busy || disabled} className={cx("h-9 rounded-store-sm px-4 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-60", tone === "danger" ? "bg-danger text-white hover:opacity-90" : "bg-action text-on-action hover:bg-action-hover")}>
      {busy ? "Saving…" : children}
    </button>
  );
}

export function QuietButton({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...props} className={cx("h-9 rounded-store-sm border border-line-strong bg-surface px-3 text-[13px] font-medium text-fg hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-60", props.className)}>
      {children}
    </button>
  );
}

// ---------- confirmation ----------

/** An accessible modal (the native <dialog>: focus is trapped, Escape closes it) for anything destructive or hard to undo. */
export function ConfirmDialog({ open, title, children, confirmLabel, tone = "danger", busy, confirmDisabled = false, onConfirm, onCancel }: { open: boolean; confirmDisabled?: boolean; title: string; children: ReactNode; confirmLabel: string; tone?: "primary" | "danger"; busy?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); onCancel(); }} className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-store border border-line bg-surface p-0 text-fg backdrop:bg-black/50">
      <div className="p-5">
        <h2 id={titleId} className="text-base font-semibold">{title}</h2>
        <div className="mt-2 text-[13px] leading-relaxed text-fg-muted">{children}</div>
      </div>
      <div className="flex justify-end gap-2 border-t border-line bg-surface-muted px-5 py-3">
        <QuietButton onClick={onCancel} disabled={busy}>Cancel</QuietButton>
        <button type="button" onClick={onConfirm} disabled={busy || confirmDisabled} className={cx("h-9 rounded-store-sm px-4 text-[13px] font-semibold disabled:opacity-60", tone === "danger" ? "bg-danger text-white hover:opacity-90" : "bg-action text-on-action hover:bg-action-hover")}>
          {busy ? "Working…" : confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

/** A button that asks first, then calls an endpoint and refreshes the page (or goes to `then`). */
export function ConfirmAction({ label, title, children, confirmLabel, request, saved, then, tone = "danger", className, disabled = false }: { label: string; title: string; children: ReactNode; confirmLabel: string; request: () => Promise<AdminResult<unknown>>; saved?: string; then?: string; tone?: "primary" | "danger"; className?: string; /** The confirm button is disabled until the dialog's own requirement is met. */ disabled?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { state, run, busy, reset } = useSaver();
  async function confirm() {
    const ok = await run(request, { saved, refresh: !then });
    if (ok) {
      setOpen(false);
      if (then) router.push(then);
    } else setOpen(false);
  }
  return (
    <div className="inline-flex flex-col items-start gap-2">
      <button type="button" onClick={() => { reset(); setOpen(true); }} className={cx("h-8 rounded-store-sm border px-3 text-xs font-medium", tone === "danger" ? "border-danger/40 text-danger hover:bg-danger-soft" : "border-line-strong text-fg hover:bg-surface-muted", className)}>
        {label}
      </button>
      <ConfirmDialog open={open} title={title} confirmLabel={confirmLabel} tone={tone} busy={busy} confirmDisabled={disabled} onConfirm={confirm} onCancel={() => setOpen(false)}>{children}</ConfirmDialog>
      {state.status === "error" && <SaveMessage state={state} />}
    </div>
  );
}

/** Convenience wrapper over adminCall for forms. */
export const call = adminCall;
