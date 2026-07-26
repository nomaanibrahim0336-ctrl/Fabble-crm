/**
 * Minimal Shopify Admin API client (spec 5.1 / 5C).
 *
 * Small authenticated wrapper around REST + GraphQL given a shop domain and
 * a decrypted access token. Used by webhook registration (step 5B), the
 * webhook processors and the backfill/reconcile jobs (step 5C).
 *
 * Rate-limit handling (spec 5.1): REST 429s are retried, honoring
 * `Retry-After` (falls back to a fixed backoff if the header is missing);
 * GraphQL is cost-based, so a `THROTTLED` error is retried after waiting
 * for the response's own `extensions.cost.throttleStatus` to report enough
 * points restored. A bounded number of retries (not infinite) so a
 * persistently-throttled backfill still fails loudly instead of hanging.
 */

import { fetchWithTimeout } from "./http";

export const SHOPIFY_API_VERSION = "2024-10";

export interface ShopifyRestResponse<T> {
  ok: boolean;
  status: number;
  /** Parsed JSON body (or null when the body is empty/not JSON). */
  data: T | null;
  /** Raw body text for error reporting. */
  text: string;
  /** Raw response headers — used to follow `Link` pagination. */
  headers: Headers;
}

/** REST 429s retried at most this many times before giving up. */
const MAX_REST_RETRIES = 4;
/** Fallback backoff (ms) when a 429 response has no `Retry-After` header. */
const DEFAULT_RETRY_AFTER_MS = 2_000;
/** GraphQL THROTTLED errors retried at most this many times. */
const MAX_GRAPHQL_RETRIES = 3;

interface GraphQlCostExtensions {
  cost?: {
    requestedQueryCost?: number;
    throttleStatus?: { maximumAvailable?: number; currentlyAvailable?: number; restoreRate?: number };
  };
}

export class ShopifyAdminClient {
  constructor(
    /** e.g. `spunkstore.myshopify.com` */
    private readonly shopDomain: string,
    /** Decrypted Admin API access token — never log this. */
    private readonly accessToken: string,
    private readonly apiVersion: string = SHOPIFY_API_VERSION,
  ) {}

  get shop(): string {
    return this.shopDomain;
  }

  private buildUrl(path: string, query?: Record<string, string>): string {
    const url = new URL(
      `https://${this.shopDomain}/admin/api/${this.apiVersion}${
        path.startsWith("/") ? path : `/${path}`
      }`,
    );
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        url.searchParams.set(key, value);
      }
    }
    return url.toString();
  }

  private async request<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    body?: unknown,
  ): Promise<ShopifyRestResponse<T>> {
    for (let attempt = 0; ; attempt++) {
      const response = await fetchWithTimeout("Shopify", url, {
        method,
        headers: {
          "X-Shopify-Access-Token": this.accessToken,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      if (response.status === 429 && attempt < MAX_REST_RETRIES) {
        const retryAfterHeader = response.headers.get("Retry-After");
        const retryAfterMs = retryAfterHeader ? Number(retryAfterHeader) * 1000 : NaN;
        await sleep(Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : DEFAULT_RETRY_AFTER_MS);
        continue;
      }

      const text = await response.text().catch(() => "");
      let data: T | null = null;
      if (text) {
        try {
          data = JSON.parse(text) as T;
        } catch {
          data = null;
        }
      }
      return { ok: response.ok, status: response.status, data, text, headers: response.headers };
    }
  }

  /**
   * REST Admin API call. `path` is relative to the versioned root, e.g.
   * `/webhooks.json` → `https://{shop}/admin/api/2024-10/webhooks.json`.
   * Never throws on HTTP errors — inspect `ok`/`status`.
   */
  async rest<T = unknown>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    query?: Record<string, string>,
  ): Promise<ShopifyRestResponse<T>> {
    return this.request<T>(method, this.buildUrl(path, query), body);
  }

  /**
   * Iterates every page of a cursor-paginated REST list endpoint (spec 5C),
   * following the `Link: <...>; rel="next"` response header until exhausted.
   * The first request uses `query`; subsequent requests use the `next` URL
   * Shopify provides verbatim (which already encodes `page_info`).
   */
  async *paginate<T = unknown>(
    path: string,
    query: Record<string, string> = {},
  ): AsyncGenerator<ShopifyRestResponse<T>> {
    let url: string | null = this.buildUrl(path, query);
    while (url) {
      const response = await this.request<T>("GET", url);
      yield response;
      url = nextPageUrl(response.headers);
    }
  }

  /**
   * GraphQL Admin API call (`/admin/api/{version}/graphql.json`). Throws on
   * transport/HTTP failure; GraphQL-level `errors` are returned for the
   * caller to inspect alongside `data`.
   */
  async graphql<T = unknown>(
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<{ data: T | null; errors?: Array<{ message: string }> }> {
    for (let attempt = 0; ; attempt++) {
      const response = await fetchWithTimeout("Shopify", 
        `https://${this.shopDomain}/admin/api/${this.apiVersion}/graphql.json`,
        {
          method: "POST",
          headers: {
            "X-Shopify-Access-Token": this.accessToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ query, variables }),
        },
      );

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
          `Shopify GraphQL request failed (${response.status}): ${detail.slice(0, 200)}`,
        );
      }

      const body = (await response.json()) as {
        data: T | null;
        errors?: Array<{ message: string; extensions?: { code?: string } }>;
        extensions?: GraphQlCostExtensions;
      };

      const throttled = body.errors?.some((e) => e.extensions?.code === "THROTTLED");
      if (throttled && attempt < MAX_GRAPHQL_RETRIES) {
        await sleep(graphqlThrottleWaitMs(body.extensions));
        continue;
      }

      return body;
    }
  }
}

/**
 * Cost-based throttle wait: how long until enough points restore to cover
 * the query just attempted (`extensions.cost` is present on every GraphQL
 * response, per Shopify's documented shape, even a THROTTLED one).
 * Falls back to a fixed 2s wait if the extension is missing/malformed.
 */
function graphqlThrottleWaitMs(extensions: GraphQlCostExtensions | undefined): number {
  const cost = extensions?.cost;
  const restoreRate = cost?.throttleStatus?.restoreRate;
  const available = cost?.throttleStatus?.currentlyAvailable;
  const requested = cost?.requestedQueryCost;
  if (!restoreRate || restoreRate <= 0 || available === undefined || requested === undefined) {
    return DEFAULT_RETRY_AFTER_MS;
  }
  const deficit = Math.max(0, requested - available);
  return Math.ceil((deficit / restoreRate) * 1000);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Extracts the `rel="next"` URL from a Shopify `Link` response header, if any. */
function nextPageUrl(headers: Headers): string | null {
  const link = headers.get("link");
  if (!link) return null;
  for (const part of link.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match) return match[1] ?? null;
  }
  return null;
}
