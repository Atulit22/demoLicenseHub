"use client";

import { useState, type FormEvent } from "react";
import { call, ConfirmAction, SaveMessage, SubmitButton, useSaver } from "./FormKit";

/**
 * The storefront menus as JSON: names, order, product slugs and on-site links. The server validates every save (labels, slugs, links that must
 * stay on this site, size limits) and says exactly what is wrong; nothing here is trusted. A syntax error is caught before anything is sent.
 */
export function NavigationEditor({ initial, source, readOnly }: { initial: string; source: "custom" | "built-in"; readOnly: boolean }) {
  const { state, run, busy } = useSaver();
  const [text, setText] = useState(initial);
  const [syntax, setSyntax] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    let menus: unknown;
    try {
      menus = JSON.parse(text);
    } catch (err) {
      return setSyntax(`That is not valid JSON: ${err instanceof Error ? err.message : "syntax error"}`);
    }
    setSyntax(null);
    await run(() => call("/api/admin/navigation", { method: "PATCH", body: { menus } }), { saved: "Menus saved. The storefront shows them within a minute." });
  }

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <label htmlFor="menus-json" className="block text-[13px] font-semibold">Menus (JSON)</label>
      <textarea
        id="menus-json"
        value={text}
        onChange={(e) => setText(e.target.value)}
        readOnly={readOnly}
        spellCheck={false}
        rows={28}
        className="block w-full rounded-store-sm border border-line-strong bg-surface p-3 font-mono text-xs leading-5"
        aria-describedby="menus-json-hint"
      />
      <p id="menus-json-hint" className="text-[11px] text-fg-muted">You are editing the {source === "custom" ? "saved custom" : "built-in"} menus. Product items name a catalogue slug; one the catalogue does not hold links to a search for its label.</p>
      {syntax && <p role="alert" className="text-[13px] text-danger">{syntax}</p>}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy}>Save menus</SubmitButton>
          {source === "custom" && (
            <ConfirmAction label="Restore built-in menus" title="Restore the built-in menus?" confirmLabel="Restore" tone="primary" saved="Built-in menus restored." request={() => call("/api/admin/navigation", { method: "DELETE" })}>
              Your saved menus are deleted and the storefront goes back to the menus shipped with the application. This cannot be undone.
            </ConfirmAction>
          )}
          <SaveMessage state={state} />
        </div>
      )}
    </form>
  );
}
