/**
 * Minimal Shopify Admin API client (spec 5.1 / 5C).
 *
 * Small authenticated wrapper around REST + GraphQL given a shop domain and
 * a decrypted access token. Used by webhook registration (step 5B), the
 * webhook processors and the backfill/reconcile jobs (step 5C).
 *
 * TODO(worker, spec 5.1 rate limits): implement leaky-bucket throttling —
 * GraphQL is cost-based (1000 points/min standard); respect
 * `extensions.cost.throttleStatus` in every GraphQL response and the
 * `X-Shopify-Shop-Api-Call-Limit` header + Retry-After on REST 429s.
 */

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
    const response = await fetch(url, {
      method,
      headers: {
        "X-Shopify-Access-Token": this.accessToken,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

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
    const response = await fetch(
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

    return (await response.json()) as {
      data: T | null;
      errors?: Array<{ message: string }>;
    };
  }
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
