# Timing Sync & Event-Triggered Messaging Simulation

Deterministic simulation of the production-grade timing contract:

| Tier | Cadence |
|------|---------|
| Courier ERP export | Every **1 hour** |
| Shopify fulfillment sync | Every **1 hour** |
| Customer messages | **Event-triggered** (exactly 20 / order across ≥4 platforms) |
| Meta Ads Purchase export | Every **6 hours** at 00:00 / 06:00 / 12:00 / 18:00 |

## Run

```bash
node load-tests/timing-sync-sim/simulate.mjs
```

Writes:

- `load-tests/timing-sync-sim/out/timing-sync-report.md`
- `load-tests/timing-sync-sim/out/timing-sync-report.json`

Optional: `SIM_OUT_DIR=/path node load-tests/timing-sync-sim/simulate.mjs`

## What it injects

1. **Stale Conversion** — `SHIP-1050` Delivered→RTO inside a Meta 6h window  
2. **Orphaned/Delayed Message** — `SHIP-1820` OFD @ 10:59 vs 11:00 courier sync  
3. **Duplicate Purchase** — `SHIP-1999` double Delivered webhook  
4. **Missed Cutoff** — `SHIP-0755` Delivered @ 11:59:55 vs Meta @ 12:00  

Also contrasts the target contract with **live Fabble schedules** from `packages/shared/src/jobs.ts` (courier poll 3h, Shopify reconcile nightly, Meta insights pull 3h / no CAPI, delivery automation triggers unwired).
