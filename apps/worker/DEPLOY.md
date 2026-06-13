# Deploying the worker

The worker is a long-running process (BullMQ workers + cron schedulers) and
cannot run on Vercel. Deploy it as a "background worker" / "private service"
on a host like Railway or Render, alongside a managed Redis instance.

## Build

From the repo root:

```
docker build -f apps/worker/Dockerfile -t fabble-worker .
docker run --env-file .env fabble-worker
```

## Required environment variables

- `REDIS_URL` - connection string for the Redis instance shared with the web app's BullMQ queues
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `META_APP_ID`
- `META_APP_SECRET`

## Fly.io + Upstash (recommended for free-tier hosting)

1. Create a free Redis database on [Upstash](https://upstash.com) and copy
   its `rediss://` connection string (TLS). `ioredis` enables TLS
   automatically for `rediss://` URLs, so no extra config is needed.
2. From the repo root, run `fly launch --no-deploy` (or reuse the included
   `apps/worker/fly.toml`).
3. Set secrets:
   ```
   fly secrets set -c apps/worker/fly.toml \
     REDIS_URL="rediss://..." \
     SUPABASE_URL="..." \
     SUPABASE_SERVICE_ROLE_KEY="..." \
     META_APP_ID="..." \
     META_APP_SECRET="..."
   ```
4. Deploy from the repo root (build context must be the repo root):
   ```
   fly deploy --config apps/worker/fly.toml --dockerfile apps/worker/Dockerfile
   ```

## Railway

1. Create a new service from this repo, set the Dockerfile path to
   `apps/worker/Dockerfile` and the build context to the repo root.
2. Add a Redis plugin to the project and set `REDIS_URL` to its connection
   string.
3. Set the remaining environment variables above.
4. Deploy. The process runs `node apps/worker/dist/index.js` and stays alive
   handling jobs and cron schedules.

## Render

1. Create a new "Background Worker" service pointing at this repo, Dockerfile
   path `apps/worker/Dockerfile`, build context `.` (repo root).
2. Add a Render Redis instance and set `REDIS_URL`.
3. Set the remaining environment variables above.
4. Deploy.
