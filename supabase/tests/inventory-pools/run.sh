#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Live Inventory (3-pool tracking) QA suite runner.
#
# Spins up a throwaway PostgreSQL 16 cluster, applies the catalog/inventory
# migration plus the pool-tracking migration, loads the test data, and runs
# every QA scenario from the spec (section 7) as hard assertions. Any failed
# assertion aborts with a non-zero exit code. Mirrors
# supabase/tests/accounting/run.sh.
#
# Usage:  supabase/tests/inventory-pools/run.sh
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MIG="$HERE/../../migrations"

PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
[ -x "$PGBIN/initdb" ] || PGBIN="$(dirname "$(command -v initdb)")"

WORKDIR="$(mktemp -d)"
DATADIR="$WORKDIR/data"
SOCKDIR="$WORKDIR/sock"
mkdir -p "$SOCKDIR"

RUN=""
if [ "$(id -u)" = "0" ]; then
  PGRUN_USER="${PGRUN_USER:-pgtest}"
  id "$PGRUN_USER" >/dev/null 2>&1 || useradd -m "$PGRUN_USER"
  chown -R "$PGRUN_USER" "$WORKDIR"
  RUN="su $PGRUN_USER -c"
fi

run() { if [ -n "$RUN" ]; then $RUN "$*"; else bash -c "$*"; fi; }

cleanup() { run "$PGBIN/pg_ctl -D $DATADIR stop -m immediate" >/dev/null 2>&1 || true; rm -rf "$WORKDIR"; }
trap cleanup EXIT

echo "▶ initdb…"
run "$PGBIN/initdb -D $DATADIR -U postgres --auth=trust" >/dev/null
echo "▶ starting cluster…"
run "$PGBIN/pg_ctl -D $DATADIR -o '-c unix_socket_directories=$SOCKDIR -c listen_addresses=\"\" -c fsync=off' -w start" >/dev/null
run "$PGBIN/psql -h $SOCKDIR -U postgres -c 'create database fabble_test;'" >/dev/null

STAGE="$WORKDIR/sql"; mkdir -p "$STAGE"
MIGS=(
  "$HERE/00_bootstrap.sql"
  "$MIG/20250101000400_catalog_inventory.sql"
  "$MIG/20260802050000_inventory_pool_tracking.sql"
)
i=0
for m in "${MIGS[@]}"; do
  cp "$m" "$STAGE/$(printf '%02d' $i)_$(basename "$m")"; i=$((i+1))
done
cp "$HERE/pool_suite.sql" "$STAGE/zz_pool_suite.sql"
[ -n "$RUN" ] && chown -R "$PGRUN_USER" "$STAGE"

for f in "$STAGE"/[0-9]*.sql; do
  echo "▶ apply $(basename "$f")"
  run "$PGBIN/psql -h $SOCKDIR -U postgres -d fabble_test -v ON_ERROR_STOP=1 -q -f $f" >/dev/null
done

echo "▶ running QA suite…"
run "$PGBIN/psql -h $SOCKDIR -U postgres -d fabble_test -q -f $STAGE/zz_pool_suite.sql"
