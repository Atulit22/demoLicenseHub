#!/usr/bin/env bash
# A production-mode (NODE_ENV=production, `next start`) copy of the storefront on a THROW-AWAY embedded PostgreSQL, for local measurement and probes.
#
#   scripts/prodmode-local.sh up      start the database, migrate, seed, load fixtures, `next build` (unless --no-build), `next start` on :3300
#   scripts/prodmode-local.sh down    stop the server and the database
#
# Everything is local and disposable: data directory .dev-db-prodmode (git-ignored), database licensehub_perf_throwaway, per-run secrets that are
# never printed or written to a file. Not production, not Neon, no provider credentials (PAYMENT_PROVIDER=fake). State lives in $PM_STATE (default .dev-db-prodmode-run).
set -u
cd "$(dirname "$0")/.."
PORT_DB="${PM_DB_PORT:-54383}"
PORT_WEB="${PM_WEB_PORT:-3300}"
STATE="${PM_STATE:-.dev-db-prodmode-run}"
DB="licensehub_perf_throwaway"
PG_BIN="node_modules/@embedded-postgres/windows-x64/native/bin"
mkdir -p "$STATE"

case "${1:-}" in
  up)
    export DEV_DB_PORT="$PORT_DB" DEV_DB_DIR=.dev-db-prodmode
    npm run db:dev > "$STATE/db.log" 2>&1 &
    echo $! > "$STATE/db.pid"
    for i in $(seq 1 60); do grep -qE "Development database ready|already running" "$STATE/db.log" 2>/dev/null && break; sleep 2; done
    grep -qE "Development database ready|already running" "$STATE/db.log" || { echo "database did not start"; tail -20 "$STATE/db.log"; exit 1; }
    node -e "const {Client}=require('pg');(async()=>{const c=new Client({connectionString:'postgresql://postgres:postgres@127.0.0.1:$PORT_DB/postgres'});await c.connect();try{await c.query('CREATE DATABASE $DB')}catch(e){if(!/already exists/.test(e.message))throw e}await c.end()})()" || exit 1
    export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:$PORT_DB/$DB"
    export ENCRYPTION_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")"
    export JOBS_SECRET="$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")"
    export COMMERCE_ENABLED=true PAYMENT_PROVIDER=fake PAYMENT_SECRET_KEY=fixture-payment-secret PAYMENT_WEBHOOK_SECRET=fixture-webhook-secret
    npm run db:migrate > "$STATE/setup.log" 2>&1 && npm run db:seed >> "$STATE/setup.log" 2>&1 && npm run db:fixtures >> "$STATE/setup.log" 2>&1 || { tail -20 "$STATE/setup.log"; exit 1; }
    export NEXT_PUBLIC_SITE_URL="https://lh-staging.example.test" # inlined at BUILD time (canonical URLs), so it must be set before the build
    [ "${2:-}" = "--no-build" ] || { npm run build > "$STATE/build.log" 2>&1 || { tail -30 "$STATE/build.log"; exit 1; }; }
    NODE_ENV=production npx next start -p "$PORT_WEB" > "$STATE/web.log" 2>&1 &
    echo $! > "$STATE/web.pid"
    for i in $(seq 1 30); do curl -s -o /dev/null "http://localhost:$PORT_WEB/" && break; sleep 2; done
    # the secrets exist only in this process tree; the probes need JOBS_SECRET, so it is written to a file that is git-ignored and deleted by `down`
    umask 077; echo "$JOBS_SECRET" > "$STATE/jobs-secret"
    echo "up: web http://localhost:$PORT_WEB, database port $PORT_DB (throw-away)"
    ;;
  down)
    for p in $(netstat -ano | grep ":$PORT_WEB " | grep LISTENING | awk '{print $5}' | sort -u); do taskkill //PID "$p" //T //F > /dev/null 2>&1; done
    "$PG_BIN/pg_ctl" stop -D .dev-db-prodmode -m fast > /dev/null 2>&1
    [ -f "$STATE/db.pid" ] && taskkill //PID "$(cat "$STATE/db.pid")" //T //F > /dev/null 2>&1
    rm -f "$STATE/jobs-secret" "$STATE"/*.pid
    echo "down"
    ;;
  *) echo "usage: $0 up [--no-build] | down"; exit 2 ;;
esac
