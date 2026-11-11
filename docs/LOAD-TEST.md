# Load and concurrency test (K2), 2026-11-10

`src/server/load/k2.load.ts`. Run it with:

```
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --import ./scripts/register-alias.mjs src/server/load/k2.load.ts
```

It also runs in CI (`.github/workflows/ci.yml`, job **load**, against a PostgreSQL service container). Correctness expectations fail the run;
timings are printed, not asserted, because no performance threshold has been agreed.

## Environment and limits of the measurement

* Windows 10 laptop, Node 25.8, embedded PostgreSQL 18.4 (`max_connections` 100), a fresh database with the real migrations.
* Handlers are called **in-process** (the same functions the routes export). This measures database work, locking and the application code; it does
  **not** measure HTTP, TLS, Netlify cold starts, network latency to a managed database, or a transaction-mode pooler. Expect absolute latencies on
  Netlify to differ; the correctness results carry over, the timings do not.
* Fake payment provider, synthetic keys (`LOADTEST-…-SYNTH`), synthetic customers. Each simulated buyer has its own client address, as real buyers do
  (otherwise they would all share one rate-limit bucket).

## Results (three runs; the figures below are from the last two clean runs and agree within ~15%)

Every correctness expectation passed in all three final runs (a first run failed one expectation because of a clock mismatch in the **test**, see
"Defects found").

| Scenario | What happened | Correctness | Latency (ms) p50 / p95 / p99 |
|---|---|---|---|
| **A** 200 buyers, 50 keys, one product, pool 10 | checkout of all 200 at once: 1.72–1.79 s wall; pay + webhook for the 50 winners: 0.78–0.87 s | exactly 50 orders, 50 fulfilled, 50 distinct keys; 150 clean refusals (149 `422 not_orderable` once stock showed 0, 1 `409 insufficient_stock` in the reservation race); no 5xx; no invariant violation | order 852–869 / 971–995 / 1244–1343; payment 232 / 263–271 / 264–437; webhook 433–476 / 539–568 / 573–592 |
| **H** same, pool **3** (the Netlify default per instance) | checkout 1.60–1.79 s; pay + webhook 0.73–0.75 s; never more than 3 active connections | identical outcome to A | order 837–962 / 900–1016 / 1169–1428 |
| **B** 20 buyers × 5 identical order requests, then × 5 identical payment starts | | 20 orders, 20 payments, 20 held keys (one per order, not per request); repeats answered 200 with the same order | order 191–207 / 264–277 / 268–282 |
| **C** 40 paid events, each delivered 3× at once | | 40 applied, 80 reported duplicate; 40 fulfilled, 40 invoices, 40 "licence ready" emails | webhook 406–451 / 483–523 / 485–527 |
| **D** 20 paid orders, 3 simultaneous full refunds each | | 20 accepted, 40 refused `409 exceeds_refundable`; no payment over-refunded | refund 124–150 / 204–228 / 206–229 |
| **E** 160 queued emails, 2 senders at once, provider failing 30% of attempts | 228 provider calls, 4 rounds | 160 sent, 0 dead, 0 delivered twice | n/a |
| **F** one customer, 40 reveals at once (limit 30 / 10 min) | | exactly 30 allowed, 10 `429`; 30 reveals logged | reveal 48–50 / 61–153 / 144–156 |
| **G** each of the 4 jobs triggered 5× at once | | no run failed; overlapping runs skipped (e.g. 1 succeeded + 4 skipped); none left `running` | n/a |

## Bottlenecks and observations

1. **Contention on one product's keys dominates.** All buyers of one product serialise on its licence rows (row locks during reservation). That is
   the mechanism that prevents overselling. In-process, the whole 200-buyer burst for one product completes in under 2 s (≈ 110 checkouts/s).
   Many products would contend far less.
2. **Pool size 3 performs like pool 10** for this burst, because the work is serialised on locks, not waiting for connections. The Netlify default
   (3 per instance) is therefore not the limiting factor. The real connection limit on Netlify is instances × 3 against the provider's pooler,
   which only a staging test can measure.
3. **Most refusals happen at order creation, not add-to-cart.** All 200 add-to-cart calls succeeded because stock was still visible when they ran;
   the order step then refused 150. The customer gets a clear stock message (existing behaviour, see the e2e S7 check). Showing "only N left" earlier
   is a product decision, not a defect.
4. **The overlap guard prevents overlap, not repetition.** When a run finishes before the next trigger arrives, that trigger runs too (seen as
   3 succeeded / 2 skipped for the fast `settleStalePayments`). Jobs are idempotent, so this is safe.

## Defects found

None in the application. Two defects in the first version of the **test** were fixed before the results above: the email scenario used the wall
clock while the queued messages carried the fixtures' clock (so nothing was due), and the connection metric counted idle connections of the
previous pool. Both are fixed in the test as it now stands (not yet committed).

## Not covered (needs staging)

HTTP/TLS overhead, Netlify cold starts and concurrency limits, the managed database's pooler and connection limit, network latency, a real
Stripe webhook rate, real SMTP throughput. Repeat scenario A against staging with a small HTTP load tool before launch.
