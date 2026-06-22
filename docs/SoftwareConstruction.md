# Fabble CRM — Software Construction & Development

How this codebase is actually built, run, and tested today — the
concrete toolchain and workflow, not aspirational process docs.
Companion to [`SoftwareDesignStructure.md`](./SoftwareDesignStructure.md)
(the *what's where*) and [`SoftwarePrinciples.md`](./SoftwarePrinciples.md)
(the *why*).

## Toolchain

| Concern | Tool |
|---|---|
| Package manager / monorepo | **npm workspaces** (`apps/*`, `packages/*`) — not pnpm/yarn |
| Language | TypeScript, `strict: true` (`tsconfig.base.json`: `noUncheckedIndexedAccess`, `noFallthroughCasesInSwitch`, ES2022 target) |
| Web framework | Next.js 14 (App Router), React 18 |
| Background jobs | BullMQ + Redis (`ioredis`) |
| Database | Supabase (PostgreSQL + Auth + RLS), accessed via `@supabase/ssr` (web) and `@supabase/supabase-js` (worker, service-role) |
| Styling | Tailwind CSS + shadcn/ui (Radix primitives), `class-variance-authority` |
| Charts | Recharts |
| Validation | Zod |
| Dev runner (worker) | `tsx watch` — no separate build step needed in dev |

## Build pipeline

Build order is **shared → web → worker**, because both apps depend on
`@fabble/shared`'s compiled `dist/` output (it has no bundler step of its
own — just `tsc`):

```
npm run build
  └─ npm run build --workspace=@fabble/shared   (tsc -p tsconfig.json)
  └─ npm run build --workspace=@fabble/web       (next build)
  └─ npm run build --workspace=@fabble/worker    (tsc -p tsconfig.json)
```

Each workspace also exposes its own scoped scripts
(`build:shared`/`build:web`/`build:worker`) for building just one piece.

## Day-to-day development commands

```bash
# install once at the repo root — npm workspaces wires up apps/* + packages/*
npm install

# install a dependency into one workspace specifically
npm install --workspace=@fabble/web <package>

# run a script scoped to one workspace
npm run <script> --workspace=@fabble/web

# the two long-running dev processes (run in separate terminals)
npm run dev:web      # next dev — apps/web
npm run dev:worker   # tsx watch src/index.ts — apps/worker

# typecheck every workspace that defines a typecheck script
npm run typecheck
```

`@fabble/shared` is consumed as a workspace package (`"@fabble/shared": "*"`
in both app `package.json`s) — editing it requires `npm run build
--workspace=@fabble/shared` (or `npm run dev` if a watch script existed;
today it doesn't, so shared changes need an explicit rebuild before
`apps/web`/`apps/worker` pick them up via their compiled `dist/`).

## Environment configuration

`.env.example` at the repo root documents every required variable —
copied to `.env`/`.env.local` and filled with real values, never
committed:

| Variable | Used by |
|---|---|
| `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Both apps — DB/auth access |
| `REDIS_URL` | `apps/worker` — BullMQ connection |
| `CREDENTIALS_ENC_KEY` | `packages/shared/crypto.ts` — AES-256-GCM key for `integrations.credentials_encrypted` |
| `SHOPIFY_API_KEY`/`SECRET`, `META_APP_ID`/`SECRET`, `WHATSAPP_VERIFY_TOKEN`, `HUB_INBOUND_SECRET` | Provider-specific OAuth/webhook verification |

Without real Supabase credentials, `createServerClient()` throws
synchronously in `middleware.ts` — this is the same gap noted in
`docs/SoftwarePrinciples.md`: there is currently no seeded local/dev
database wired up in this environment, only the schema (migrations) and
seed SQL.

## Database changes

Schema changes are **forward-only SQL migration files** in
`supabase/migrations/`, named `YYYYMMDDHHMMSS_description.sql` and applied
in lexical/timestamp order — 27 files today, each either a CREATE TABLE
for a new domain or an ALTER TABLE adding columns to an existing one (see
`docs/SoftwareDesignStructure.md`). There is no down-migration
convention; rollback means writing a new forward migration that undoes
the change.

## Testing

- **`packages/shared`** has the only automated tests in the repo:
  Node's built-in `node --test`, run against **compiled output**
  (`test/*.test.mjs` imports from `../dist/*.js`, not the `.ts` source) —
  `npm test --workspace=@fabble/shared` runs `build` first, then the
  tests. Covers `phone.ts` (E.164 normalization edge cases) and
  `crypto.ts` (encrypt/decrypt round-trips).
- **`apps/web`** and **`apps/worker`** have no automated test suite today
  — `typecheck` (`tsc --noEmit`) and `next lint` are the only automated
  checks. Feature verification in this project has so far relied on
  manual/Playwright-driven browser checks against the real dev server
  (see the dashboard granularity verification approach used in an earlier
  session) rather than a Jest/Vitest/Playwright test suite committed to
  the repo.

## Conventions actually enforced in code

- **Phone-first identity** (`packages/shared/phone.ts`,`identity.ts`) —
  every new customer-identity code path must normalize to E.164 before
  any lookup/write.
- **RBAC guard on every mutating API route** — `requireRole(capability)`
  as the first line of the handler body (see any file in
  `apps/web/src/app/api/**` other than `webhooks`/`inbound`).
- **Error shape**: every API error response is
  `{ error: { code, message } }` (`apiError()` in `lib/api-auth.ts`),
  matching the spec's section 8 contract — not ad hoc error strings.
- **No bundler-level secrets**: credentials only ever touch
  `crypto.ts`'s encrypt/decrypt functions; nothing else reads/writes
  `integrations.credentials_encrypted` directly.

## Known gaps (honest state, not aspirational)

- No CI workflow committed (`.github/workflows` doesn't exist) — typecheck
  and lint are local-only today, not gated on push/PR.
- No `.eslintrc`/`.prettierrc` beyond Next.js's built-in `next lint`
  defaults.
- No test suite for `apps/web`/`apps/worker` — only `packages/shared` has
  automated tests.
- No seeded, running database in this environment — `supabase/seed.sql`
  exists but has not been applied to a live project.
