# Build and run the Fabble CRM background worker (BullMQ + Redis).
# Build context must be the repo root, e.g.:
#   docker build -f apps/worker/Dockerfile -t fabble-worker .
FROM node:20-slim AS build
WORKDIR /repo

COPY package.json package-lock.json ./
COPY apps/worker/package.json apps/worker/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/worker apps/worker

RUN npm run build --workspace=@fabble/shared && npm run build --workspace=@fabble/worker

FROM node:20-slim AS runtime
WORKDIR /repo
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY apps/worker/package.json apps/worker/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --omit=dev

COPY --from=build /repo/packages/shared/dist packages/shared/dist
COPY --from=build /repo/apps/worker/dist apps/worker/dist

CMD ["node", "apps/worker/dist/index.js"]
