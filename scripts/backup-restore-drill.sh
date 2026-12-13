#!/usr/bin/env bash
# A local backup-and-restore drill on THROW-AWAY embedded PostgreSQL clusters. No Neon, no production, no real data, no network.
#
#   scripts/backup-restore-drill.sh
#
# WHAT THIS IS: a COLD PHYSICAL backup (the source cluster is stopped cleanly, its data directory is copied byte for byte and hashed), restored into a
# fresh directory, started as a second cluster on another port and checked with `npm run restore:verify` (migrations, the application's integrity
# invariants, EVERY licence key decrypted and fingerprint-matched, row counts equal to the source). Failure cases: wrong key, no key, corrupted ciphertext,
# an invalid backup (control file missing) and an incomplete restore (a table's data file missing).
# WHAT THIS IS NOT: a pg_dump/pg_restore logical dump (those binaries are not installed here), a hot backup, point-in-time recovery, a managed-database
# restore or any test of Neon. It proves the procedure and the verifier, not the production backup.
# The encryption key is generated per run, kept in this process only and never printed or written to a file.
set -u
cd "$(dirname "$0")/.."
BIN="node_modules/@embedded-postgres/windows-x64/native/bin"
SRC=.dev-db-drill-src; BAK=.dev-db-drill-backup; RST=.dev-db-drill-restore; BAD1=.dev-db-drill-bad1; BAD2=.dev-db-drill-bad2
P_SRC=54386; P_RST=54387; P_BAD=54388
DB=licensehub_drill_throwaway
LOG=.dev-db-drill-log
PASS=0; FAIL=0
ok() { echo "PASS  $1"; PASS=$((PASS+1)); }
no() { echo "FAIL  $1"; FAIL=$((FAIL+1)); }
expect() { # expect <description> <expected exit> <actual exit>
  if [ "$3" = "$2" ]; then ok "$1 (exit $3)"; else no "$1 (expected exit $2, got $3)"; fi; }
cleanup() { for d in $SRC $RST $BAD1 $BAD2; do [ -f "$d/postmaster.pid" ] && "$BIN/pg_ctl" stop -D "$d" -m immediate > /dev/null 2>&1; done; }
trap cleanup EXIT
rm -rf $SRC $BAK $RST $BAD1 $BAD2 $LOG; mkdir -p $LOG

export ENCRYPTION_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")"
export COMMERCE_ENABLED=true PAYMENT_PROVIDER=fake PAYMENT_SECRET_KEY=fixture-payment-secret PAYMENT_WEBHOOK_SECRET=fixture-webhook-secret
q() { node -e "const {Client}=require('pg');(async()=>{const c=new Client({connectionString:process.argv[1]});await c.connect();const r=await c.query(process.argv[2]);console.log(r.rows.map(x=>Object.values(x).join('|')).join('\n'));await c.end()})().catch(e=>{console.error(e.message);process.exit(1)})" "$1" "$2"; }
counts() { q "$1" "select table_name || '|' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1"; }
url() { echo "postgresql://postgres:postgres@127.0.0.1:$1/$DB"; }

echo "== 1. source cluster (port $P_SRC)"
DEV_DB_PORT=$P_SRC DEV_DB_DIR=$SRC npm run db:dev > $LOG/src-db.log 2>&1 &
SRC_PID=$!
for i in $(seq 1 60); do grep -q "Development database ready" $LOG/src-db.log 2>/dev/null && break; sleep 2; done
grep -q "Development database ready" $LOG/src-db.log || { echo "source cluster did not start"; tail $LOG/src-db.log; exit 1; }
node -e "const {Client}=require('pg');(async()=>{const c=new Client({connectionString:'postgresql://postgres:postgres@127.0.0.1:$P_SRC/postgres'});await c.connect();await c.query('CREATE DATABASE $DB');await c.end()})()" || exit 1
export DATABASE_URL="$(url $P_SRC)"
{ npm run db:migrate && npm run db:seed && npm run db:fixtures; } > $LOG/src-setup.log 2>&1 || { tail $LOG/src-setup.log; exit 1; }
S_KEYS=$(q "$DATABASE_URL" 'select count(*) from "LicenceInventory"'); S_ORD=$(q "$DATABASE_URL" 'select count(*) from "Order"')
S_ALL=$(counts "$DATABASE_URL"); S_MIG=$(q "$DATABASE_URL" 'select count(*) from "_prisma_migrations"')
S_IDX=$(q "$DATABASE_URL" "select count(*) from pg_indexes where schemaname='public'"); S_TABLES=$(echo "$S_ALL" | wc -l); S_ROWS=$(echo "$S_ALL" | awk -F'|' '{s+=$2} END {print s}')
S_CON=$(q "$DATABASE_URL" "select count(*) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where n.nspname='public'")
echo "source: $S_TABLES tables, $S_ROWS rows, keys=$S_KEYS orders=$S_ORD migrations=$S_MIG indexes=$S_IDX constraints=$S_CON"
[ "$S_KEYS" -gt 0 ] && ok "source holds licence keys to protect ($S_KEYS)" || no "source has no keys"

echo "== 2. backup: clean stop, byte-for-byte copy, manifest"
"$BIN/pg_ctl" stop -D $SRC -m fast > /dev/null 2>&1; sleep 2
taskkill //PID $SRC_PID //T //F > /dev/null 2>&1
cp -r $SRC $BAK && rm -f $BAK/postmaster.pid
manifest() { (cd "$1" && find . -type f ! -name postmaster.pid ! -name '*.log' | LC_ALL=C sort | while read -r f; do printf '%s  %s\n' "$(sha256sum "$f" | cut -d' ' -f1)" "$f"; done); }
manifest $SRC > $LOG/manifest-src.txt; manifest $BAK > $LOG/manifest-bak.txt
cmp -s $LOG/manifest-src.txt $LOG/manifest-bak.txt && ok "backup manifest identical to the stopped source ($(wc -l < $LOG/manifest-bak.txt) files, $(du -sk $BAK | cut -f1) KB)" || no "backup differs from the source"
[ -f $BAK/PG_VERSION ] && [ -f $BAK/global/pg_control ] && ok "backup validation: PG_VERSION $(cat $BAK/PG_VERSION) and global/pg_control present" || no "backup validation"

echo "== 3. restore into a fresh directory and start it (port $P_RST)"
cp -r $BAK $RST
"$BIN/pg_ctl" start -D $RST -o "-p $P_RST" -w -l $LOG/restored.log > /dev/null 2>&1 && ok "restored cluster starts (crash-recovery free: clean shutdown copy)" || { no "restored cluster did not start"; tail $LOG/restored.log; }
export DATABASE_URL="$(url $P_RST)"
R_KEYS=$(q "$DATABASE_URL" 'select count(*) from "LicenceInventory"'); R_ALL=$(counts "$DATABASE_URL"); R_MIG=$(q "$DATABASE_URL" 'select count(*) from "_prisma_migrations"')
R_IDX=$(q "$DATABASE_URL" "select count(*) from pg_indexes where schemaname='public'"); R_CON=$(q "$DATABASE_URL" "select count(*) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where n.nspname='public'")
[ "$S_ALL" = "$R_ALL" ] && [ "$S_MIG|$S_IDX|$S_CON" = "$R_MIG|$R_IDX|$R_CON" ] && ok "every table's row count ($S_TABLES tables, $S_ROWS rows), the migrations, indexes ($R_IDX) and constraints ($R_CON) equal the source" || no "counts differ from the source"
VALID=$(q "$DATABASE_URL" "select count(*) from pg_constraint c join pg_namespace n on n.oid=c.connamespace where n.nspname='public' and not c.convalidated")
[ "$VALID" = "0" ] && ok "every constraint is validated" || no "$VALID unvalidated constraints"

echo "== 4. restore:verify on the restored database"
npm run restore:verify -- --expect-orders "$S_ORD" --expect-keys "$S_KEYS" --sample 100000 > $LOG/verify-good.log 2>&1; expect "right key, every key decrypted" 0 $?
grep -E "key custody" $LOG/verify-good.log | sed 's/^/        /'
WRONG="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")"
ENCRYPTION_KEY="$WRONG" npm run restore:verify -- --sample 100000 > $LOG/verify-wrong.log 2>&1; expect "wrong key is refused" 1 $?
ENCRYPTION_KEY="" npm run restore:verify > $LOG/verify-nokey.log 2>&1; expect "missing key is refused" 2 $?
unset DEV_DB_PORT
q "$DATABASE_URL" "update \"LicenceInventory\" set \"keyCiphertext\"=substr(\"keyCiphertext\",1,length(\"keyCiphertext\")-4)||'AAAA' where id=(select id from \"LicenceInventory\" order by \"createdAt\",id limit 1)" > /dev/null
npm run restore:verify -- --sample 100000 > $LOG/verify-corrupt.log 2>&1; expect "one corrupted ciphertext is detected" 1 $?
grep -E "key custody" $LOG/verify-corrupt.log | sed 's/^/        /'

echo "== 5. the restored database runs the application (production build, port 3301)"
if [ -d .next ]; then
  export JOBS_SECRET=drill NEXT_PUBLIC_SITE_URL=https://lh-staging.example.test
  NODE_ENV=production npx next start -p 3301 > $LOG/web.log 2>&1 &
  for i in $(seq 1 30); do curl -s -o /dev/null http://localhost:3301/ && break; sleep 2; done
  PCT=$(curl -s http://localhost:3301/products | grep -oE "[0-9]+-?–?[0-9]* of [0-9]+<!-- --> products" | head -1 | sed "s/<!-- -->//")
  [ -n "$PCT" ] && ok "storefront lists the catalogue from the restored database ($PCT)" || no "storefront shows no catalogue"
  CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "content-type: application/json" -H "origin: https://lh-staging.example.test" -d '{"email":"fixture-customer@example.test","password":"fixture-customer-dev-password"}' http://localhost:3301/api/auth/login)
  [ "$CODE" = "200" ] && ok "a fixture customer can sign in against the restored database" || no "sign-in answered $CODE"
  for p in $(netstat -ano | grep ":3301 " | grep LISTENING | awk '{print $5}' | sort -u); do taskkill //PID "$p" //T //F > /dev/null 2>&1; done
else echo "SKIP  no .next build present: run npm run build first for the application check"; fi

echo "== 6. invalid backup and incomplete restore must not pass silently"
cp -r $BAK $BAD1; rm -f $BAD1/global/pg_control
"$BIN/pg_ctl" start -D $BAD1 -o "-p $P_BAD" -w -l $LOG/bad1.log > /dev/null 2>&1; expect "backup without pg_control does not start" 1 $?
cp -r $BAK $BAD2
OID=$(q "$(url $P_RST)" "select pg_relation_filepath('\"LicenceInventory\"')")
"$BIN/pg_ctl" stop -D $RST -m fast > /dev/null 2>&1
rm -f "$BAD2/$OID"
"$BIN/pg_ctl" start -D $BAD2 -o "-p $P_BAD" -w -l $LOG/bad2.log > /dev/null 2>&1
DATABASE_URL="$(url $P_BAD)" npm run restore:verify > $LOG/verify-incomplete.log 2>&1; R=$?
[ "$R" != "0" ] && ok "restore missing the licence inventory's data file fails verification (exit $R)" || no "incomplete restore passed verification"
"$BIN/pg_ctl" stop -D $BAD2 -m immediate > /dev/null 2>&1

echo "== result: $PASS passed, $FAIL failed (logs in $LOG, git-ignored)"
rm -rf $BAD1 $BAD2
[ "$FAIL" = "0" ]
