#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Accounting & P&L QA suite runner.
#
# Spins up a throwaway PostgreSQL 16 cluster, applies the accounting-relevant
# migrations plus a thin bootstrap that stubs the Supabase-only helpers
# (auth.uid, RLS helpers, roles), loads the master test data, and runs all 7
# QA test cases as hard assertions. Any failed assertion aborts with a non-zero
# exit code.
#
# Usage:  supabase/tests/accounting/run.sh
#
# Requirements: a PostgreSQL 16 server install (initdb/pg_ctl/psql on PATH or
# under /usr/lib/postgresql/16/bin). PostgreSQL refuses to run as root, so if
# you are root the script drops privileges to an unprivileged user ($PGRUN_USER,
# default 'pgtest') which must exist and own $DATADIR's parent.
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

RUN=""                       # command prefix to drop privileges when root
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

# Migrations applied in dependency order (only those the P&L functions touch).
# Stage every file into the work dir so an unprivileged $PGRUN_USER can read
# them regardless of the repo's parent-directory permissions.
STAGE="$WORKDIR/sql"; mkdir -p "$STAGE"
MIGS=(
  "$HERE/00_bootstrap.sql"
  "$MIG/20250101000400_catalog_inventory.sql"
  "$MIG/20250101000500_orders.sql"
  "$MIG/20250101002400_orders_soft_delete.sql"
  "$MIG/20260731000000_accounting.sql"
  "$MIG/20260731010000_accounting_v2.sql"
  "$MIG/20260731020000_accounting_v2_fixes.sql"
  # Revenue-on-delivery rewrite: adds pl_order_delivered_at() and re-points
  # pl_net_revenue/pl_cogs/pl_order_count at it. Omitting it meant the suite
  # asserted against the superseded order-creation-date semantics.
  "$MIG/20260731120000_accounting_delivered_revenue.sql"
  # Restores the oversell guard that accounting_v2_fixes dropped when it
  # recreated adjust_inventory_level with the p_unit_cost arg; TEST 1/4 drive
  # stock through that function, so the suite must exercise the live version.
  "$MIG/20260820060000_restore_inventory_negative_stock_guard.sql"
)
i=0
for m in "${MIGS[@]}"; do
  cp "$m" "$STAGE/$(printf '%02d' $i)_$(basename "$m")"; i=$((i+1))
done
cp "$HERE/pl_suite.sql" "$STAGE/zz_pl_suite.sql"
[ -n "$RUN" ] && chown -R "$PGRUN_USER" "$STAGE"

for f in "$STAGE"/[0-9]*.sql; do
  echo "▶ apply $(basename "$f")"
  run "$PGBIN/psql -h $SOCKDIR -U postgres -d fabble_test -v ON_ERROR_STOP=1 -q -f $f" >/dev/null
done

echo "▶ running QA suite…"
run "$PGBIN/psql -h $SOCKDIR -U postgres -d fabble_test -q -f $STAGE/zz_pl_suite.sql"
