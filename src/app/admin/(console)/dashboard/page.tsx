import { redirect } from "next/navigation";
import { guard } from "../_lib/guard";

// The dashboard lives at /admin; this alias keeps /admin/dashboard working. Guarded like every other admin page.
export default async function DashboardAlias() {
  return guard("dashboard:read", () => redirect("/admin"));
}
