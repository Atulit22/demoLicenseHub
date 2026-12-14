// Display helpers for discount codes on the admin screens. Pure.

import type { Tone } from "@/components/admin/ui";
import { formatBps, formatMoney } from "./format";
import { STORE_CURRENCY } from "@/lib/currency";

type C = { kind: "percent" | "fixed"; percentBps: number | null; amountCents: number | null; currency: string | null; active: boolean; startsAt: Date | null; endsAt: Date | null; maxRedemptions: number | null; uses: number };

export const describeCouponValue = (c: Pick<C, "kind" | "percentBps" | "amountCents" | "currency">): string =>
  c.kind === "percent" ? `${formatBps(c.percentBps ?? 0)} off` : `${formatMoney(c.amountCents, c.currency ?? STORE_CURRENCY)} off`;

export function couponState(c: C, now: Date): { label: string; tone: Tone } {
  if (!c.active) return { label: "Deactivated", tone: "neutral" };
  if (c.endsAt && now >= new Date(c.endsAt)) return { label: "Expired", tone: "neutral" };
  if (c.startsAt && now < new Date(c.startsAt)) return { label: "Scheduled", tone: "info" };
  if (c.maxRedemptions !== null && c.uses >= c.maxRedemptions) return { label: "Used up", tone: "warning" };
  return { label: "Active", tone: "success" };
}
