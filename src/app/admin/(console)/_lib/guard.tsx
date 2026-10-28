import type { ReactNode } from "react";
import { notFound, redirect } from "next/navigation";
import { Denied } from "@/components/admin/ui";
import { isId } from "@/server/commerce/validation";
import type { Permission } from "@/server/auth/types";
import { can, getAdminPageContext, type PageCtx } from "@/server/admin/pageAuth";

export type SP = Promise<Record<string, string | string[] | undefined>>;
export type IdParams = Promise<{ id: string }>;

/**
 * The gate every admin screen's data section passes through: no valid session -> sign-in; a valid session without the
 * permission -> the "no access" panel (the data is never read). The session is validated against the database here,
 * whatever the layout or the proxy already did.
 */
export async function guard(permission: Permission, render: (ctx: PageCtx) => Promise<ReactNode> | ReactNode): Promise<ReactNode> {
  const ctx = await getAdminPageContext();
  if (!ctx) redirect("/admin/login");
  if (!can(ctx, permission)) return <Denied permission={permission} />;
  return render(ctx);
}

/** A record id from the address, or 404: a malformed id is answered exactly like one that does not exist. */
export async function idOf(params: IdParams): Promise<string> {
  const { id } = await params;
  if (!isId(id)) notFound();
  return id;
}
