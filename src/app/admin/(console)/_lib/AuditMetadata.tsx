/** A compact, readable rendering of an audit record's metadata: changed fields as "name: from → to", anything else as JSON. */
export function AuditMetadata({ value }: { value: unknown }) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length === 0) return <span className="text-fg-subtle">—</span>;
  const meta = value as Record<string, unknown>;
  const changes = meta.changes && typeof meta.changes === "object" ? (meta.changes as Record<string, { from?: unknown; to?: unknown }>) : null;
  const show = (v: unknown) => (v === null || v === undefined ? "∅" : typeof v === "string" ? v : JSON.stringify(v));
  const rest = Object.fromEntries(Object.entries(meta).filter(([k]) => k !== "changes"));
  return (
    <div className="space-y-0.5 text-xs">
      {changes &&
        Object.entries(changes).map(([field, c]) => (
          <p key={field}>
            <span className="font-medium">{field}</span>: <span className="text-fg-muted">{show(c?.from)}</span> → <span>{show(c?.to)}</span>
          </p>
        ))}
      {Object.keys(rest).length > 0 && <p className="break-all font-mono text-[11px] text-fg-muted">{JSON.stringify(rest)}</p>}
    </div>
  );
}
