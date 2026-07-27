import { createServer, type Server } from "node:http";

/**
 * Minimal HTTP liveness endpoint for the worker.
 *
 * The worker itself has no HTTP surface -- it's a pure BullMQ job
 * processor -- which was never a problem on Railway (no health check is
 * required there unless you opt in via `railway.json`'s
 * `healthcheckPath`). Platforms built around web services, however --
 * AWS App Runner chief among them -- require the container to bind a port
 * and answer an HTTP health check before they'll consider a deployment
 * healthy, and will otherwise mark it unhealthy/keep recycling it forever
 * even though the actual worker process (queues, Redis connection) is
 * completely fine. This mirrors `apps/web`'s `/api/health` semantics
 * exactly: a liveness check only ("is the process up and responsive"),
 * deliberately checking nothing external (Redis/Supabase) -- that's a
 * separate concern a load balancer's health check isn't the right place
 * to conflate with "is a downstream dependency degraded".
 */
export function startHealthServer(): Server {
  const port = Number(process.env.PORT) || 8080;

  const server = createServer((req, res) => {
    if (req.url === "/" || req.url === "/health" || req.url === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: "Not found." } }));
  });

  server.listen(port, () => {
    console.log(`Health check server listening on :${port} (/, /health, /api/health)`);
  });

  return server;
}
