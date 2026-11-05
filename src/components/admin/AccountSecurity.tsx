"use client";

import { useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import { Badge, Notice, Panel } from "./ui";
import { call, ConfirmAction, QuietButton, SaveMessage, SubmitButton, TextInput, useSaver } from "./FormKit";
import { formatDateTime } from "@/lib/admin/format";

export interface SecurityState {
  mfaEnabled: boolean;
  mfaPending: boolean;
  mfaRequired: boolean;
  mfaAvailable: boolean;
  codesRemaining: number;
}
export interface SessionRow {
  id: string;
  current: boolean;
  createdAt: Date | string;
  lastUsedAt: Date | string;
  expiresAt: Date | string;
  device: string;
}

/**
 * The signed-in administrator's own security: change password, two-step verification (authenticator app + recovery codes) and live
 * sessions. Every action posts to /api/admin/me/*; the server re-checks identity, password and code each time, so nothing here is
 * trusted. Secrets (the setup key, recovery codes) are held in this component's memory only while on screen and are never stored.
 */
export function AccountSecurity({ security, sessions }: { security: SecurityState; sessions: SessionRow[] }) {
  return (
    <div className="space-y-5">
      {security.mfaRequired && !security.mfaEnabled && (
        <Notice tone="warning" title="Two-step verification is required">
          Administrators must use an authenticator app. Set it up below; until you do, the rest of the console is closed to you.
        </Notice>
      )}
      <TwoStep security={security} />
      <PasswordPanel />
      <SessionsPanel sessions={sessions} />
    </div>
  );
}

// ---------- password ----------

function PasswordPanel() {
  const { state, run, busy } = useSaver();
  const ref = useRef<HTMLFormElement>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const ok = await run(() => call("/api/admin/me/password", { method: "POST", body: { currentPassword: form.get("currentPassword"), newPassword: form.get("newPassword"), confirmPassword: form.get("confirmPassword") } }), { saved: "Password changed. Your other sessions were signed out." });
    if (ok) ref.current?.reset();
  }
  return (
    <Panel title="Password" description="Changing your password signs you out everywhere else. You stay signed in here.">
      <form ref={ref} onSubmit={submit} noValidate className="grid max-w-md gap-3" aria-label="Change password">
        <TextInput label="Current password" name="currentPassword" type="password" autoComplete="current-password" required />
        <TextInput label="New password" name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} hint="At least 12 characters. A few random words make a strong passphrase." />
        <TextInput label="Repeat new password" name="confirmPassword" type="password" autoComplete="new-password" required />
        <div className="flex items-center gap-3">
          <SubmitButton busy={busy}>Change password</SubmitButton>
          <SaveMessage state={state} />
        </div>
      </form>
    </Panel>
  );
}

// ---------- two-step verification ----------

type Phase = { kind: "idle" } | { kind: "setup"; secret: string; qr: string } | { kind: "codes"; codes: string[]; heading: string };

function TwoStep({ security }: { security: SecurityState }) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const start = useSaver();
  const verify = useSaver();

  if (phase.kind === "codes") return <RecoveryCodes codes={phase.codes} heading={phase.heading} onDone={() => setPhase({ kind: "idle" })} />;

  if (phase.kind === "setup") {
    return (
      <Panel title="Set up two-step verification" description="Scan the code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…), then enter the 6-digit code it shows.">
        <div className="grid gap-5 sm:grid-cols-[auto_1fr]">
          <Image src={phase.qr} alt="QR code containing the setup key for your authenticator app" width={176} height={176} unoptimized className="size-44 rounded-store-sm border border-line bg-white p-1" />
          <div className="space-y-3">
            <div>
              <p className="text-xs font-medium text-fg">Can’t scan? Enter this key by hand</p>
              <p className="mt-1 break-all rounded-store-sm border border-line bg-surface-muted px-2 py-1.5 font-mono text-[13px] tracking-wider" data-testid="setup-key">{phase.secret}</p>
              <p className="mt-1 text-[11px] text-fg-muted">Time-based, 6 digits, 30 seconds. This key is shown only now.</p>
            </div>
            <form
              noValidate
              aria-label="Confirm your authenticator"
              onSubmit={async (e) => {
                e.preventDefault();
                const code = String(new FormData(e.currentTarget).get("code") ?? "");
                await verify.run(() => call<{ recoveryCodes: string[] }>("/api/admin/me/mfa/enable", { method: "POST", body: { code } }), {
                  onSaved: (d) => setPhase({ kind: "codes", codes: d.recoveryCodes, heading: "Two-step verification is on" }),
                });
              }}
              className="grid max-w-xs gap-3"
            >
              <TextInput label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" required maxLength={7} className="font-mono" />
              <div className="flex items-center gap-3">
                <SubmitButton busy={verify.busy}>Turn on</SubmitButton>
                <QuietButton onClick={() => setPhase({ kind: "idle" })}>Cancel</QuietButton>
              </div>
              <SaveMessage state={verify.state} />
            </form>
          </div>
        </div>
      </Panel>
    );
  }

  if (!security.mfaEnabled) {
    return (
      <Panel title="Two-step verification" description="Adds a code from your phone to every sign-in, so a stolen password alone is not enough.">
        {!security.mfaAvailable ? (
          <Notice tone="warning">Two-step verification cannot be set up yet: the server has no ENCRYPTION_KEY, which protects the authenticator secret. Ask whoever runs the server to set it.</Notice>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone="warning">Off</Badge>
            <QuietButton
              disabled={start.busy}
              onClick={() => start.run(() => call<{ secret: string; qr: string }>("/api/admin/me/mfa/setup", { method: "POST", body: {} }), { refresh: false, onSaved: (d) => setPhase({ kind: "setup", secret: d.secret, qr: d.qr }) })}
            >
              {security.mfaPending ? "Restart setup" : "Set up two-step verification"}
            </QuietButton>
            <SaveMessage state={start.state} />
          </div>
        )}
      </Panel>
    );
  }

  return (
    <Panel title="Two-step verification" description="A code from your authenticator app is needed at every sign-in.">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone="success">On</Badge>
          <span className="text-[13px] text-fg-muted">
            {security.codesRemaining} unused recovery {security.codesRemaining === 1 ? "code" : "codes"}
          </span>
        </div>
        {security.codesRemaining <= 2 && <Notice tone="warning">You are running low on recovery codes. Make a new set below.</Notice>}
        <ProtectedAction
          title="Make new recovery codes"
          hint="The old codes stop working. You will see the new ones once."
          submit="Make new codes"
          path="/api/admin/me/mfa/recovery-codes"
          onDone={(d) => setPhase({ kind: "codes", codes: (d as { recoveryCodes: string[] }).recoveryCodes, heading: "Your new recovery codes" })}
        />
        {security.mfaRequired ? (
          <p className="text-[13px] text-fg-muted">Two-step verification is required for administrators here, so it cannot be turned off.</p>
        ) : (
          <ProtectedAction title="Turn off two-step verification" hint="You will be signed out of your other sessions." submit="Turn off" tone="danger" path="/api/admin/me/mfa/disable" onDone={() => undefined} />
        )}
      </div>
    </Panel>
  );
}

/** A form that proves ownership (password + a code) before a sensitive two-step action. */
function ProtectedAction({ title, hint, submit, path, tone = "primary", onDone }: { title: string; hint: string; submit: string; path: string; tone?: "primary" | "danger"; onDone: (data: unknown) => void }) {
  const { state, run, busy } = useSaver();
  const [open, setOpen] = useState(false);
  const [recovery, setRecovery] = useState(false);
  if (!open) return <div><QuietButton onClick={() => setOpen(true)}>{title}</QuietButton></div>;
  return (
    <form
      noValidate
      aria-label={title}
      className="grid max-w-sm gap-3 rounded-store-sm border border-line bg-surface-muted p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const value = String(f.get("factor") ?? "");
        const ok = await run(() => call(path, { method: "POST", body: { password: f.get("password"), ...(recovery ? { recoveryCode: value } : { code: value }) } }), { onSaved: onDone, saved: "Done." });
        if (ok) setOpen(false);
      }}
    >
      <p className="text-[13px] font-medium">{title}</p>
      <p className="text-[11px] text-fg-muted">{hint}</p>
      <TextInput label="Your password" name="password" type="password" autoComplete="current-password" required />
      <TextInput label={recovery ? "Recovery code" : "Authenticator code"} name="factor" required autoComplete="one-time-code" inputMode={recovery ? "text" : "numeric"} maxLength={recovery ? 40 : 7} />
      <button type="button" onClick={() => setRecovery((v) => !v)} className="w-fit text-left text-[12px] text-primary hover:underline">{recovery ? "Use my authenticator app" : "Use a recovery code instead"}</button>
      <div className="flex items-center gap-3">
        <SubmitButton busy={busy} tone={tone}>{submit}</SubmitButton>
        <QuietButton onClick={() => setOpen(false)}>Cancel</QuietButton>
      </div>
      <SaveMessage state={state} />
    </form>
  );
}

function RecoveryCodes({ codes, heading, onDone }: { codes: string[]; heading: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = codes.join("\n");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <Panel title={heading} description="Save these recovery codes now. Each works once if you lose your phone. They are shown only this time.">
      <div className="space-y-4">
        <ul className="grid max-w-md grid-cols-2 gap-2 font-mono text-[13px]" aria-label="Recovery codes" data-testid="recovery-codes">
          {codes.map((c) => <li key={c} className="rounded-store-sm border border-line bg-surface-muted px-2 py-1.5">{c}</li>)}
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <QuietButton onClick={copy}>{copied ? "Copied" : "Copy codes"}</QuietButton>
          <a download="licensehub-recovery-codes.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(`LicenseHub administrator recovery codes\nEach code works once.\n\n${text}\n`)}`} className="inline-flex h-9 items-center rounded-store-sm border border-line-strong bg-surface px-3 text-[13px] font-medium hover:bg-surface-muted">Download</a>
        </div>
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="mt-0.5 size-4" />
          I have saved these codes somewhere safe.
        </label>
        <QuietButton onClick={() => { onDone(); window.location.reload(); }} disabled={!saved}>Continue</QuietButton>
      </div>
    </Panel>
  );
}

// ---------- sessions ----------

function SessionsPanel({ sessions }: { sessions: SessionRow[] }) {
  const others = sessions.filter((s) => !s.current).length;
  return (
    <Panel
      title="Active sessions"
      description="Where you are signed in. Sessions end after 8 hours, or 30 minutes without activity. If you do not recognise one, end it and change your password."
      actions={
        others > 0 ? (
          <ConfirmAction label="Sign out all other sessions" title="Sign out everywhere else?" confirmLabel="Sign out others" request={() => call("/api/admin/me/sessions/revoke-others", { method: "POST", body: {} })} saved="Other sessions ended.">
            <p>Every session except this one ends. They will need to sign in again.</p>
          </ConfirmAction>
        ) : undefined
      }
    >
      <ul className="divide-y divide-line">
        {sessions.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-[13px]">
            <div className="min-w-0">
              <p className="font-medium text-fg">{s.device} {s.current && <Badge tone="info">This session</Badge>}</p>
              <p className="text-xs text-fg-muted">Signed in {formatDateTime(s.createdAt)} · last active {formatDateTime(s.lastUsedAt)} · ends {formatDateTime(s.expiresAt)}</p>
            </div>
            {!s.current && (
              <ConfirmAction label="End session" title="End this session?" confirmLabel="End session" request={() => call(`/api/admin/me/sessions/${s.id}`, { method: "DELETE" })} saved="Session ended.">
                <p>{s.device}, last active {formatDateTime(s.lastUsedAt)}, is signed out immediately.</p>
              </ConfirmAction>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
