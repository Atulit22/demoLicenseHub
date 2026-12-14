// Who is told, internally, that a new paid order needs manual fulfilment (docs/MANUAL-FULFILMENT.md).
//
// The Tresbizz team's mailbox is a business setting, not a secret, so it has a default here and an environment override
// (ORDER_NOTIFY_EMAIL). The SMTP credentials that DELIVER the message are separate (SMTP_URL / MAIL_FROM) and never appear in code.

import { log } from "../logger";

export const DEFAULT_ORDER_NOTIFY_EMAIL = "Sales@tresbizztech.com";

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

/** The configured recipient, or the default when it is unset. A malformed value is logged and ignored: the team is still told. */
export function orderNotifyRecipient(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const raw = env.ORDER_NOTIFY_EMAIL?.trim();
  if (!raw) return DEFAULT_ORDER_NOTIFY_EMAIL;
  if (!EMAIL_RE.test(raw)) {
    log("error", "order_notify.invalid_recipient", { using: "default" });
    return DEFAULT_ORDER_NOTIFY_EMAIL;
  }
  return raw;
}
