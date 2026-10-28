import { Panel, TableWrap, Td, Th, tableClass, trClass } from "@/components/admin/ui";
import { formatDateTime } from "@/lib/admin/format";
import { AuditMetadata } from "./AuditMetadata";

interface AuditRowView {
  id: string;
  createdAt: Date;
  adminEmail: string;
  action: string;
  metadata: unknown;
}

/** The latest audit records for one record, shown at the foot of its detail page (only to administrators who may read the audit log). */
export function AuditHistory({ rows }: { rows: AuditRowView[] }) {
  return (
    <div className="mt-4">
      <Panel title="Recent changes" flush description="From the audit log.">
        <TableWrap label="Recent changes to this record">
          <table className={tableClass}>
            <thead>
              <tr><Th>When</Th><Th>Who</Th><Th>Action</Th><Th>Detail</Th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={trClass}>
                  <Td className="whitespace-nowrap text-fg-muted">{formatDateTime(r.createdAt)}</Td>
                  <Td>{r.adminEmail}</Td>
                  <Td className="font-medium">{r.action}</Td>
                  <Td><AuditMetadata value={r.metadata} /></Td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Panel>
    </div>
  );
}
