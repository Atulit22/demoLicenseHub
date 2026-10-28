import Link from "next/link";
import { EmptyState, Panel } from "@/components/admin/ui";

export const metadata = { title: "Not found" };

/** An admin record that does not exist, or an address that is not an admin screen. */
export default function ConsoleNotFound() {
  return (
    <div className="mx-auto mt-8 max-w-xl">
      <Panel flush>
        <EmptyState title="Not found" action={<Link href="/admin" className="text-[13px] text-primary hover:underline">Back to the dashboard</Link>}>
          That record does not exist, or the address is wrong.
        </EmptyState>
      </Panel>
    </div>
  );
}
