# Fabble CRM — Tech Stack

## Architecture

npm workspaces monorepo (`apps/*`, `packages/*`) — two deployable services plus a shared library.

## `apps/web` — Next.js app (deployed to Vercel)

- **Framework**: Next.js 14.2.15 (App Router), React 18.3.1
- **Language**: TypeScript 5.5.4
- **Backend/DB**: Supabase (`@supabase/supabase-js` 2.45.4, `@supabase/ssr` 0.5.2) — Postgres + GoTrue auth + PostgREST, pooled via Supavisor on Supabase's hosted side
- **Queue client**: BullMQ 5.12 + ioredis 5.10.1 (enqueues jobs for the worker; also backs the in-route Redis rate limiter)
- **Validation**: Zod 4.4.3
- **UI**: Tailwind CSS 3.4 (+ `tailwindcss-animate`), Radix UI primitives, `lucide-react` icons, `class-variance-authority`/`clsx` for variant styling, `recharts` for charts, `sonner` for toasts, `nextjs-toploader`
- **Documents/exports**: `exceljs`, `pdf-lib`

## `apps/worker` — background worker (deployed to Railway)

- **Runtime**: Node.js ≥20, TypeScript 5.5.4, run via `tsx` in dev / compiled `tsc` in prod
- **Queue**: BullMQ 5.12 + ioredis 5.10.1 (job processors: webhook-ingest, sync-jobs, automations, plus stub queues for message-send/courier-tracking-poll)
- **DB client**: `@supabase/supabase-js` 2.45.4 (service-role, bypasses RLS)
- **Validation**: Zod 4.4.3 (inbound WhatsApp webhook schemas)
- **Other**: `ws` (websocket client)

## `packages/shared`

Pure TypeScript library (RBAC capabilities, order-status transition rules, queue/job-name constants, identity/upsert RPC wrappers), compiled with `tsc`, consumed by both apps via the `@fabble/*` workspace protocol. Tested with Node's built-in `node:test` runner against compiled `dist/*.js`.

## Infrastructure

- **Database**: Supabase-hosted Postgres (migrations in `supabase/migrations/`, local dev via Supabase CLI + `supabase/config.toml`/`seed.sql`)
- **Cache/Queue broker**: Redis — **Upstash** (`rediss://` TLS endpoint) in every deployed environment, shared `REDIS_URL` between BullMQ (both apps) and the rate limiter (apps/web). Connection options are built by `@fabble/shared`'s `buildRedisConnectionOptions()` (`packages/shared/src/redis.ts`), tuned for Upstash's idle-connection drops and IPv6 DNS flakiness (`family: 4`, capped exponential `retryStrategy`), and shared by every ioredis call site (`apps/worker/src/connection.ts`, `apps/web/src/lib/queue.ts`, `apps/web/src/lib/rate-limit.ts`, `apps/web/src/lib/infra-health.ts`) instead of each re-deriving its own options.
- **Object storage**: Supabase Storage by default (branding logo/background, the private `whatsapp-media` bucket). **AWS S3** is a drop-in alternative for branding uploads only — set `AWS_S3_BUCKET`/`AWS_REGION` (`apps/web/src/lib/aws/s3.ts`) and `/api/settings/branding/logo|background` upload there instead; unset, and the app behaves exactly as before.
- **Web hosting**: Vercel (or any Node 20 host — AWS included; the app has no Vercel-specific runtime dependency beyond `next build`/`next start`)
- **Worker hosting**: Railway (`railway.json` — Railpack builder), or any long-running Node 20 process (AWS ECS/EC2 included)
- **Connectivity/health**: `GET /api/ready` and Settings → System Health (`apps/web/src/lib/infra-health.ts`) both run real checks against Supabase (a bounded query), Redis (a PING) and, when configured, AWS S3 (a `HeadBucket` call) — not just "env var is set".
- **CI**: GitHub Actions (`.github/workflows/ci.yml`) — install → lint → typecheck → build → test, on push to `main` and all PRs

## Tooling

- ESLint 8.57 + `typescript-eslint` 7 + `eslint-config-next` 14 (pinned to match Next 14's peer requirement)
- Prettier 3.8 (configured, not yet enforced repo-wide)
