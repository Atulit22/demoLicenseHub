# Estimate of the Netlify credits the six scheduled jobs consume. ESTIMATE, not a measurement: the SQL statement counts come from
# `npm run jobs:measure` (measured); round-trip time, framework overhead, cold starts and memory are ASSUMPTIONS stated below.
# Rates (docs.netlify.com, read 2026-12-13): functions compute 10 credits per GB-hour; web requests 2 credits per 10,000; default function memory 1 GB.
import sys
STMT = {"sendEmails": 9, "releaseExpiredReservations": 7, "settleStalePayments": 4, "reconcilePayments": 4, "checkIntegrity": 34, "alertOperators": 19}  # measured, empty queue
CURRENT = {"sendEmails": 1, "releaseExpiredReservations": 1, "settleStalePayments": 5, "reconcilePayments": 60, "checkIntegrity": 60, "alertOperators": 15}  # minutes
PROPOSED = {"sendEmails": 5, "releaseExpiredReservations": 10, "settleStalePayments": 10, "reconcilePayments": 60, "checkIntegrity": 60, "alertOperators": 15}
DAYS = 30
def run(sched, rtt, app_over=0.05, sched_over=0.15, cold_app=1.5, cold_sched=0.3, cold_from=5):
    ticks = gbs = 0.0; per = {}
    for j, m in sched.items():
        n = DAYS * 24 * 60 // m
        a = app_over + STMT[j] * rtt                    # the app's job route, seconds
        s = a + sched_over                              # the scheduled function waits for the whole HTTP call
        if m >= cold_from: a += cold_app; s += cold_app + cold_sched   # pessimistic: anything not at most every 2-3 minutes starts cold
        per[j] = (n, n * (a + s))                       # 1 GB: GB-seconds = seconds
        ticks += n; gbs += n * (a + s)
    credits = gbs / 3600 * 10 + ticks * 2 / 10000       # functions compute + one web request per tick
    return ticks, gbs, credits, per
MODELS = (("warm: only hourly jobs start cold", 60), ("pessimistic: every job at 5+ min starts cold", 5))
for model, cold_from in MODELS:
    print(model)
    for name, sched in (("current  (1,1,5,60,60,15 min)", CURRENT), ("new     (5,10,10,60,60,15 min)", PROPOSED)):
        for rtt in (0.010, 0.030, 0.080):
            t, g, c, per = run(sched, rtt, cold_from=cold_from)
            print(f"  {name}  RTT {int(rtt*1000):>2} ms  ticks {int(t):>6,}  runs {int(t*2):>7,}  GB-h {g/3600:5.1f}  credits/month {c:5.0f}")
    print()
