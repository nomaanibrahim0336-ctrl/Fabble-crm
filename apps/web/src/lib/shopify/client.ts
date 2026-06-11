/**
 * Minimal Shopify Admin API client (spec 5.1).
 *
 * Small authenticated wrapper around REST + GraphQL given a shop domain and
 * a decrypted access token. Reused by webhook registration (this step) and
 * by the webhook processors / backfill jobs in later steps.
 *
 * TODO(worker, spec 5.1 rate limits): implement leaky-bucket throttling —
 * GraphQL is cost-based (1000 points/min standard); respect
 * `extensions.cost.throttleStatus` in every GraphQL response and the
 * `X-Shopify-Shop-Api-Call-Limit` header + Retry-After on REST 429s. Kept
 * simple here because this step only issues a handful of registration calls.
 */

export const SHOPIFY_API_VERSION = "2024-10";

export interface ShopifyRestResponse<T> {
  ok: boolean;
  status: number;
  /** Parsed JSON body (or null when the body is empty/not JSON). */
  data: T | null;
  /** Raw body text for error reporting. */
  text: string;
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

  /**
   * REST Admin API call. `path` is relative to the versioned root, e.g.
   * `/webhooks.json` → `https://{shop}/admin/api/2024-10/webhooks.json`.
   * Never throws on HTTP errors — inspect `ok`/`status`.
   */
  async rest<T = unknown>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<ShopifyRestResponse<T>> {
    const url = `https://${this.shopDomain}/admin/api/${this.apiVersion}${
      path.startsWith("/") ? path : `/${path}`
    }`;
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
    return { ok: response.ok, status: response.status, data, text };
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
