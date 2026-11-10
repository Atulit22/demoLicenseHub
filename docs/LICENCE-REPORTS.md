# Defective licence keys: reporting, replacing, withdrawing

A customer who has been shown a key that does not work reports it from their order (**Account > Orders > View licences > "This key does not work"**).
That opens an ordinary support request (topic *licence key*) with a **licence report** attached. An administrator decides it from
**Admin > Support > the request > "Reported licence key"**. Nothing about the key changes until an administrator decides.

## Who can do what

| Action | Who | Rules |
|---|---|---|
| Report a key | The customer who owns the order | Only a key they have **already been shown** (a key never revealed cannot be judged), only a **live** key (not withdrawn, order not refunded, cancelled or failed), **one open report per key**. Rate-limited with the other support requests (10 per hour). Open even while ordering is closed. |
| Decide a report | An administrator holding `licences:manage` **and** `support:manage` (both roles by default) | Needs a confirmation and a note the customer will read. Audited (`licence_report.decide`). |
| Withdraw a report | The customer, by closing the support request | An open report becomes *withdrawn*; the key can be reported again. |

## The three decisions

| Decision | The reported key | The order line | The customer |
|---|---|---|---|
| **Replace** | Becomes `invalid` **for good** (never returned to the pool, never resold) and its assignment is withdrawn | A **different available key of the same product** is assigned (picked with `FOR UPDATE SKIP LOCKED`, so two decisions or an order at the same moment can never take the same key). It stays *assigned* until the customer reveals it, like a first delivery | Told on the ticket and by email (no key in either). The old key can no longer be revealed; the new one appears in the licence list |
| **Withdraw (invalidate), no replacement** | The same | Holds no live key afterwards | Told on the ticket and by email. A refund of that line is then no longer blocked by the revealed-key rule (which only concerns live, delivered keys). The refund itself still goes through the refund request and the refund ledger |
| **Decline** | Unchanged | Unchanged | Told why, on the ticket and by email. The key can be reported again |

Replace is **all or nothing**: with no available key of that product, nothing at all changes (the reported key stays as it was), the administrator is told, and the
report stays open. Restock and decide again, or withdraw without a replacement.

## What is recorded

* `LicenceReport` (one per ticket): status (`open`, `replaced`, `invalidated`, `declined`, `withdrawn`), who decided and when, the note, the replacement assignment.
* The old assignment keeps its row (`revokedAt` set) and a new row is added for the replacement, so the history of which key an order line held is complete.
* The fulfilment trail gets `licence_revoked` and `licence_assigned` events (key row ids and counts only); the audit log gets one row per decision.
* **No key, ciphertext or fingerprint appears** in a report, a ticket message, an email, an audit row, a log line or an exception. The admin screen shows the key's row id, supplier and import batch
  (so a credit or replacement can be claimed from the supplier), never the key. A customer could type a key into their description: the form tells them not to, and staff are told never to quote one.

## Deployment

* Migration `20261118000000_licence_reports`: one additive table. **Run it before** the application version that serves the endpoints. An older application never reads the table.
* Rollback (manual, after deploying the previous application): `DROP TABLE "LicenceReport";`. This loses the reports and who decided them (the audit log and the tickets keep the history) but **not**
  the effect of a decision: withdrawn keys stay `invalid` and replacement assignments stay in place.
* No new setting or permission.

## Owner decisions still needed (nothing here assumes them)

1. **Replace or refund first?** Today an administrator chooses case by case. Is a replacement the default, and may a customer ask for a refund instead after a failed replacement?
2. **How many replacements may one order line have?** There is no cap; each is an audited decision.
3. **Supplier recovery.** Whether and how a withdrawn key is claimed back from the supplier (credit, replacement key). The screen shows the supplier and batch reference to support a claim; the process is the owner's.
4. **While a payment dispute is open** (Admin > Exceptions > Provider cases) a **replacement is refused** and withdrawing without replacement still works. This is the conservative choice until the owner decides.
5. **Customer wording.** The messages the customer reads for each outcome are in `src/server/repositories/licenceReports.ts` (`customerText`): the owner should approve them.

## Limits

* A report is about a key the customer was shown. There is no automatic check that the key is really defective: that is the administrator's judgement (try it, ask the supplier).
* Withdrawing a key does not refund anything. Money still moves only through the refund ledger.
