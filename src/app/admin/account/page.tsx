import { Suspense } from "react";
import { redirect } from "next/navigation";
import { AccountSecurity } from "@/components/admin/AccountSecurity";
import { PageHead, TableSkeleton } from "@/components/admin/ui";
import { getAdminPageContext } from "@/server/admin/pageAuth";
import * as q from "@/server/admin/queries";

export const metadata = { title: "My account" };

export default function AccountPage() {
  return (
    <>
      <PageHead title="My account" description="Your password, two-step verification and sessions. Only you can see and change these." />
      <Suspense fallback={<TableSkeleton rows={4} label="Loading your account" />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  const ctx = await getAdminPageContext();
  if (!ctx) redirect("/admin/login");
  const { security, sessions } = await q.accountOverview(ctx);
  return <AccountSecurity security={security} sessions={sessions} />;
}
