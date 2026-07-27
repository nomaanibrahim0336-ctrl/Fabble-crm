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

# ---------- Builder ----------
FROM node:20-slim AS builder
WORKDIR /app

# Copy just the manifests first so `npm ci` is cached across builds unless
# a dependency actually changed -- avoids re-installing on every source edit.
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/couriers/package.json packages/couriers/package.json

# --ignore-scripts: the root package.json's `postinstall` (which builds
# @fabble/shared/@fabble/couriers -- see packages/shared and
# packages/couriers' own package.json history for why that lives at the
# root, not per-package) would otherwise fire right here, before any
# source below has been copied in, and fail with "tsconfig.json does not
# exist". Source is copied next, then the same build is run explicitly.
RUN npm ci --ignore-scripts

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/couriers packages/couriers
COPY apps/worker apps/worker

# Only the packages the worker actually needs -- apps/web is never built
# here (its package.json above exists solely so `npm ci` can resolve the
# workspace list; the directory has no source in this image).
RUN npm run build:shared && npm run build:couriers && npm run build:worker

# ---------- Runtime ----------
FROM node:20-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# node_modules is copied whole (not pruned) so the npm-workspace symlinks
# (node_modules/@fabble/shared -> ../packages/shared, etc.) keep resolving
# correctly -- the relative directory layout below must match the builder's.
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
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
