# Fabble CRM worker — production container image.
#
# Build context MUST be the repository root (this is an npm workspaces
# monorepo: apps/worker depends on the sibling @fabble/shared and
# @fabble/couriers packages via the workspace protocol, so the build needs
# to see the whole repo, not just apps/worker).
#
#   docker build -f apps/worker/Dockerfile -t fabble-crm-worker .
#
# Exposes the liveness endpoint added in apps/worker/src/health-server.ts
# (PORT, default 8080) — required by platforms (AWS App Runner, ECS with a
# load-balanced/health-checked service) that gate "healthy" on an HTTP
# response; Railway needed no such thing, which is why this didn't exist
# until the worker moved off it.
#
# apps/web's package.json is deliberately never copied into any stage
# below: npm workspaces discovers workspaces by globbing the filesystem
# ("apps/*"), not from a fixed list, so simply not including that
# directory keeps its dependency tree (Next.js, Recharts, the AWS SDK,
# the whole Tailwind toolchain...) out of this image entirely instead of
# npm hoisting it into node_modules anyway. That alone took the built
# image from ~1GB down to a fraction of that.

# ---------- deps: full install, needed to compile with tsc ----------
FROM node:20-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/worker/package.json apps/worker/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/couriers/package.json packages/couriers/package.json
# --ignore-scripts: the root package.json's `postinstall` (which builds
# @fabble/shared/@fabble/couriers) would otherwise fire right here, before
# any source has been copied in, and fail with "tsconfig.json does not
# exist". The same build is run explicitly below once source is present.
RUN npm ci --ignore-scripts

# ---------- builder: compile shared -> couriers -> worker ----------
FROM deps AS builder
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/couriers packages/couriers
COPY apps/worker apps/worker
RUN npm run build:shared && npm run build:couriers && npm run build:worker

# ---------- prod-deps: production-only install for the runtime image ----------
FROM node:20-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/worker/package.json apps/worker/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/couriers/package.json packages/couriers/package.json
RUN npm ci --omit=dev --ignore-scripts

# ---------- runtime ----------
FROM node:20-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# node_modules comes from prod-deps (no devDependencies, no apps/web) --
# not pruned further, so the npm-workspace symlinks
# (node_modules/@fabble/shared -> ../packages/shared, etc.) keep resolving;
# the relative directory layout below must match the deps stages' layout.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/package.json ./package.json
COPY --from=builder /app/packages/shared/package.json packages/shared/package.json
COPY --from=builder /app/packages/shared/dist packages/shared/dist
COPY --from=builder /app/packages/couriers/package.json packages/couriers/package.json
COPY --from=builder /app/packages/couriers/dist packages/couriers/dist
COPY --from=builder /app/apps/worker/package.json apps/worker/package.json
COPY --from=builder /app/apps/worker/dist apps/worker/dist

# Runs as the non-root `node` user the base image already provides,
# rather than root -- least-privilege default for a container that
# processes webhook payloads and holds decrypted integration credentials
# in memory.
USER node

EXPOSE 8080

CMD ["node", "apps/worker/dist/index.js"]
