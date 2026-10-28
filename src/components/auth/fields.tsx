"use client";

import { Eye, EyeOff } from "lucide-react";
import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { cx } from "@/lib/cx";

const input =
  "h-10 w-full rounded-store-sm border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-fg-subtle focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary/40 aria-[invalid=true]:border-danger disabled:bg-surface-muted";

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  label: string;
  hint?: ReactNode;
  error?: string | null;
}

function Described({ id, hint, error }: { id: string; hint?: ReactNode; error?: string | null }) {
  return (
    <>
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-fg-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-xs font-medium text-danger">
          {error}
        </p>
      )}
    </>
  );
}

const describedBy = (id: string, hint?: ReactNode, error?: string | null) => [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;

/** A labelled input. The hint and error are tied to the input with aria-describedby; an error is announced. */
export function Field({ label, hint, error, className, ...props }: FieldProps) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-fg">
        {label}
      </label>
      <input id={id} className={input} aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, hint, error)} {...props} />
      <Described id={id} hint={hint} error={error} />
    </div>
  );
}

/** Password input with a show / hide control. The control is a real button, reachable by keyboard, and says what it does. */
export function PasswordField({ label, hint, error, className, ...props }: FieldProps) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-fg">
        {label}
      </label>
      <div className="relative">
        <input id={id} type={shown ? "text" : "password"} className={cx(input, "pr-11")} aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, hint, error)} {...props} />
        <button
          type="button"
          onClick={() => setShown((s) => !s)}
          aria-pressed={shown}
          aria-label={shown ? "Hide password" : "Show password"}
          className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-store-sm text-fg-muted hover:text-fg"
        >
          {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
        </button>
      </div>
      <Described id={id} hint={hint} error={error} />
    </div>
  );
}

/** A form-level message. Errors use role="alert" so a screen reader announces them when they appear. */
export function Notice({ kind, children }: { kind: "error" | "success" | "info"; children: ReactNode }) {
  const styles = { error: "border-danger/40 bg-danger-soft text-fg", success: "border-success/40 bg-success-soft text-fg", info: "border-info/40 bg-info-soft text-fg" }[kind];
  return (
    <div role={kind === "error" ? "alert" : "status"} className={cx("rounded-store-sm border px-3 py-2 text-sm", styles)}>
      {children}
    </div>
  );
}

export function Errors({ messages }: { messages: string[] }) {
  return (
    <Notice kind="error">
      {messages.length === 1 ? (
        messages[0]
      ) : (
        <ul className="list-disc pl-4">
          {messages.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
    </Notice>
  );
}

export const PASSWORD_HINT = "At least 12 characters. A few unrelated words work well; no symbols or capitals are required.";

/** The form column plus a short explanatory column, left-aligned like the rest of the site. */
export function AuthLayout({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="grid gap-8 pt-6 pb-16 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:gap-16">
      <div>{children}</div>
      {aside && <aside className="text-sm text-fg-muted lg:pt-1">{aside}</aside>}
    </div>
  );
}
