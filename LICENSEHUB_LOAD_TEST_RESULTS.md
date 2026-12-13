# Load test results (2026-12-10)

Raw data: `docs/load-results/`. Tools: `src/server/load/k2.load.ts --ladder=...` (concurrent purchases, in process), `scripts/load/http-load.mjs` (HTTP, new), `scripts/load/round-robin.mjs` (local balancer, new).

**Test machine (everything below shares it):** AMD Ryzen 5 5600H, 12 logical CPUs, 15.3 GB RAM, Windows 10, Node 26.13, embedded PostgreSQL 18.4 (`max_connections` 100). The load generator, the Next.js server(s) and PostgreSQL ran on the same laptop, and other developer sessions were using the CPU at the same time (about 25% busy before each run). **These are lower bounds for this laptop, not predictions for Vercel/Neon.** No capacity beyond what is tabulated is claimed.

## A. Concurrent purchases (the correctness-critical path), 50 to 1,000 simultaneous checkouts, IN PROCESS (not HTTP)

**This section tests purchase CORRECTNESS, not web capacity.** The "buyers" are concurrent function calls into the service layer inside one Node process: no HTTP server, no network, no page rendering, no browser. It says nothing about how many visitors the site can serve (section B does, and it fails above about 250 readers on this laptop). Real handlers in process, real migrations, fake payment provider, synthetic keys. Every buyer checks out at the same instant (keys = a quarter of the buyers), then every winner pays and the signed webhook is delivered. Pool of 10 connections; the largest size is repeated with a pool of 3 (the serverless per-instance default).

| Buyers / keys | Orders accepted | Refused (stock) | 5xx / thrown | Checkout wall | Checkouts/s | Order p50 / p95 / p99 (ms) | Pay p95 | Webhook p95 | Integrity violations |
|---|---|---|---|---|---|---|---|---|---|
| 50 / 13 | 13 | 37 | 0 | 0.65 s | 77 | 266 / 328 / 385 | 115 | 197 | 0 |
| 100 / 25 | 25 | 75 | 0 | 0.67 s | 149 | 334 / 425 / 514 | 194 | 240 | 0 |
| 250 / 63 | 63 | 187 | 0 | 1.45 s | 173 | 719 / 799 / 1101 | 192 | 476 | 0 |
| 500 / 125 | 125 | 375 | 0 | 2.49 s | 201 | 1330 / 1452 / 1889 | 365 | 829 | 0 |
| 1000 / 250 | 250 | 750 | 0 | 4.97 s | 201 | 2573 / 2765 / 3815 | 710 | 1659 | 0 |
| 1000 / 250, pool 3 | 250 | 750 | 0 | 5.93 s | 169 | 3006 / 3194 / 4387 | 798 | 1691 | 0 |

At every size: exactly as many orders as keys, every accepted order fulfilled with a distinct key, **no key assigned twice, no oversell, no orphan reservation, all repository integrity checks clean**; every refusal was a clean stock refusal (`422 not_orderable` / `409 insufficient_stock`). Latency grows linearly with concurrency (one event loop doing the work), throughput plateaus near 200 checkouts/s on this machine. Pool 3 was about 16% slower than pool 10, not a failure. The default K2 scenarios (200 buyers/50 keys, duplicate requests, duplicate webhooks, refunds, emails, rate limit, jobs) are unchanged and still described in `docs/LOAD-TEST.md`; the ladder run passed with 0 failed expectations (`k2-ladder-2026-12-10.log`).
Not covered: HTTP/TLS, cold starts, a real pooler, a real Stripe/PayPal webhook rate.

## B. HTTP load on the production build (anonymous browsing)

Mix: 25% home, 15% listing, 15% category, 30% product, 5% publisher, 8% search, 2% health. Closed-loop virtual users, think time 2 s (50%-150%), each with its own client address, 5 s ramp then a 30 s measured window, gzip. 10 s timeout. Static assets (served by a CDN in production), checkout and login are **not** included. Errors = timeout, connection error or HTTP >= 500; there were no 429s and no unexpected 404s.

**One `next start` process**

| VUs | Throughput (req/s) | p50 | p95 | p99 (ms) | Errors | Server CPU (% of one core) | RSS |
|---|---|---|---|---|---|---|---|
| 50 | 22.2 | 109 | 766 | 1432 | 0 | 87 | 435 MB |
| 100 | 26.2 | 1840 | 2790 | 3063 | 0 | 113 | 544 MB |
| 250 | 33.3 | 6049 | 12763 | 12860 | 0.2% | 145 | 791 MB |
| 500 | 21.8 | 15639 | 20394 | 21707 | **55% (timeouts)** | 166 | 1.3 GB |
| 1000 | 36.6 | 31723 | 35687 | 35809 | **89% (timeouts, 913 connection refused)** | 204 | 1.9 GB |

**Four identical instances behind a round-robin balancer (same laptop)**

| VUs | Throughput (req/s) | p50 | p95 | p99 (ms) | Errors | Server CPU (% of one core, 4 procs) |
|---|---|---|---|---|---|---|
| 50 | 24.3 | 50 | 95 | 153 | 0 | 117 |
| 100 | 47.5 | 71 | 361 | 713 | 0 | 217 |
| 250 | 71.9 | 1387 | 2417 | 2654 | 0 | 332 |
| 500 | 35.8 | 6793 | 12827 | 18732 | 8.1% | 322 |
| 1000 | 41.6 | 17011 | 22486 | 23509 | 56% | 413 |

## What this does and does not show

* **Tested and good:** purchase correctness (no oversell, no duplicate key) held at 1,000 simultaneous in-process checkouts (A); this is not an HTTP capacity figure. Browsing: one process serves about 50 concurrent readers with p95 under 0.8 s; four processes serve 100 with p95 under 0.4 s, 250 with p95 about 2.4 s and no errors.
* **Tested and failing:** at 500 and 1,000 concurrent browsing users (about 250 and 500 requests/s offered at 2 s think time) both configurations time out. Past saturation, throughput falls because abandoned requests still consume CPU (congestion collapse). **Do not state that the site handles 500 or 1,000 concurrent visitors; this test shows it does not on this hardware without a CDN or more instances.**
* **Not tested:** real horizontal scaling on Vercel, Neon pooling under many instances, a CDN in front, checkout over HTTP (the fake provider is refused by a production build; correctness is covered by A), the effect of the other developer sessions (unmeasured), repeat runs (each cell is a single run; the 1-instance ladder was not repeated, so treat single cells as +/-20%).
* **Where the time goes** (CPU profile of the server under load, `LICENSEHUB_SCALABILITY_AUDIT.md`): React/Next rendering 38%, Node streams/compression 14%, app and icon code 13%, database drivers under 3%. The limit is per-request render cost (about 35-40 ms CPU per dynamic page), not the database.
