#!/usr/bin/env bash
# Runs ONE browser-suite group on its OWN fresh throw-away database and its OWN freshly started `next dev --webpack` server, then stops the server.
#   e2e/run-isolated.sh <admin|checkout-features|a11y> [logfile]
# Needs a throw-away PostgreSQL on 127.0.0.1:${E2E_PG_PORT:-54383} (scripts/prodmode-local.sh up starts one). Per-run ENCRYPTION_KEY, never printed or stored.
# Samples the server tree's working set every 5 s into <log>.rss and counts server-side "restarting"/"Fast Refresh" lines into the summary, so a hot-reload or memory problem is
# visible as data instead of guessed. A suite's failure screenshots (e2e-fail*.png) are written to the current directory by the suites themselves.
set -u
cd "$(dirname "$0")/.."
SUITE="${1:?suite}"; LOG="${2:-docs/verification/logs/e2e-$SUITE.log}"
PG="${E2E_PG_PORT:-54383}"; PORT=3217
DBN="licensehub_e2e_throwaway_$(date +%s)"
node -e "const {Client}=require('pg');(async()=>{const c=new Client({connectionString:'postgresql://postgres:postgres@127.0.0.1:$PG/postgres'});await c.connect();await c.query('CREATE DATABASE $DBN');await c.end()})()" || exit 2
export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:$PG/$DBN"
export ENCRYPTION_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")"
export COMMERCE_ENABLED=true PAYMENT_PROVIDER=fake PAYMENT_SECRET_KEY=fixture-payment-secret PAYMENT_WEBHOOK_SECRET=fixture-webhook-secret NEXT_PUBLIC_SITE_URL="http://localhost:$PORT"
{ npm run db:migrate && npm run db:seed && npm run db:fixtures; } > "$LOG.setup" 2>&1 || { tail "$LOG.setup"; exit 2; }
for p in $(netstat -ano | grep ":$PORT " | grep LISTENING | awk '{print $5}' | sort -u); do taskkill //PID "$p" //T //F > /dev/null 2>&1; done
rm -rf .next/dev
npx next dev --webpack -p $PORT > "$LOG.server" 2>&1 &
for i in $(seq 1 60); do curl -s -o /dev/null "http://localhost:$PORT/" && break; sleep 2; done
SERVER_PID=$(netstat -ano | grep ":$PORT " | grep LISTENING | awk '{print $5}' | head -1)
( while kill -0 $$ 2>/dev/null; do tasklist //FI "PID eq $SERVER_PID" //FO CSV //NH 2>/dev/null | awk -F'","' '{print strftime("%T"), $5}' >> "$LOG.rss"; sleep 5; done ) &
SAMPLER=$!
export E2E_BASE="http://localhost:$PORT" E2E_DB_URL="$DATABASE_URL" E2E_ENCRYPTION_KEY="$ENCRYPTION_KEY"
START=$(date +%s); RC=0
npm run e2e:warmup > "$LOG.warmup" 2>&1
case "$SUITE" in
  admin) npm run e2e:admin > "$LOG" 2>&1; RC=$? ;;
  checkout-features) npm run e2e:checkout > "$LOG" 2>&1; RC=$?; npm run e2e:features >> "$LOG" 2>&1; R2=$?; [ $RC = 0 ] && RC=$R2 ;;
  a11y) npm run e2e:a11y > "$LOG" 2>&1; RC=$? ;;
  *) echo "unknown suite"; RC=2 ;;
esac
END=$(date +%s)
kill $SAMPLER > /dev/null 2>&1
for p in $(netstat -ano | grep ":$PORT " | grep LISTENING | awk '{print $5}' | sort -u); do taskkill //PID "$p" //T //F > /dev/null 2>&1; done
{
  echo "suite=$SUITE exit=$RC seconds=$((END-START)) database=$DBN"
  echo "server log: restarts/reload lines: $(grep -ciE 'restarting|memory threshold' "$LOG.server")"
  echo "peak working set (K): $(awk '{gsub(/[^0-9]/,"",$2); if ($2+0>m) m=$2+0} END {print m}' "$LOG.rss" 2>/dev/null)"
  grep -E "checks|passed|failed|SKIP" "$LOG" | tail -4
} | tee "$LOG.summary"
exit $RC
