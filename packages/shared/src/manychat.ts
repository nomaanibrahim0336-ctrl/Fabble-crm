/**
 * ManyChat API client and helpers (spec 5.4). Used by apps/web (connect
 * validation, automation action handlers via the worker) for Instagram/
 * Facebook DM flows.
 *
 * Rate limit: ManyChat allows ~10 req/sec — callers that issue many requests
 * (the worker) are responsible for throttling; this client issues one
 * request per call.
 */

import { fetchWithTimeout } from "./http";

const MANYCHAT_API_BASE_URL = "https://api.manychat.com";

export interface ManyChatPageInfo {
  id: number | string;
  name: string;
}

export interface ManyChatSubscriber {
  id: number | string;
  first_name?: string;
  last_name?: string;
  phone?: string;
}

export interface ManyChatTag {
  id: number | string;
  name: string;
}

export interface ManyChatFlow {
  id: number | string;
  name: string;
  ns?: string;
}

/** Minimal ManyChat API client (spec 5.4). All calls are bearer-authenticated with the page's API key. */
export class ManyChatClient {
  constructor(private readonly apiKey: string) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetchWithTimeout("ManyChat", `${MANYCHAT_API_BASE_URL}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        ...init.headers,
      },
    });
    const json = (await response.json().catch(() => null)) as
      | { data?: T; status?: string; message?: string; error?: string }
      | null;
    if (!response.ok || json === null || json.status === "error") {
      throw new Error(json?.message ?? json?.error ?? `ManyChat API request to ${path} failed (${response.status}).`);
    }
    return (json.data ?? (json as unknown)) as T;
  }

  /** `GET /fb/page/getInfo` — validates the API key and identifies the connected page (spec 5.4). */
  async getPageInfo(): Promise<ManyChatPageInfo> {
    return this.request<ManyChatPageInfo>("/fb/page/getInfo");
  }

  /** `POST /fb/subscriber/findBySystemField` — links a subscriber to a customer by phone (spec 5.4). */
  async findSubscriberByPhone(phone: string): Promise<ManyChatSubscriber | null> {
    try {
      return await this.request<ManyChatSubscriber>("/fb/subscriber/findBySystemField", {
        method: "POST",
        body: JSON.stringify({ phone }),
      });
    } catch {
      return null;
    }
  }

  /** `POST /fb/sending/sendFlow` — triggers a flow for a subscriber (e.g. post-delivery review request, spec 5.4/6.8). */
  async sendFlow(subscriberId: number | string, flowNs: string): Promise<void> {
    await this.request("/fb/sending/sendFlow", {
      method: "POST",
      body: JSON.stringify({ subscriber_id: subscriberId, flow_ns: flowNs }),
    });
  }

  /** `POST /fb/subscriber/addTag` — syncs a customer tag onto the ManyChat subscriber (spec 5.4). */
  async addTag(subscriberId: number | string, tagId: number | string): Promise<void> {
    await this.request("/fb/subscriber/addTag", {
      method: "POST",
      body: JSON.stringify({ subscriber_id: subscriberId, tag_id: tagId }),
    });
  }

  /** `POST /fb/subscriber/removeTag` (spec 5.4). */
  async removeTag(subscriberId: number | string, tagId: number | string): Promise<void> {
    await this.request("/fb/subscriber/removeTag", {
      method: "POST",
      body: JSON.stringify({ subscriber_id: subscriberId, tag_id: tagId }),
    });
  }

  /** `GET /fb/page/getTags` — populates the tag picker in the automation builder (spec 5.4). */
  async getTags(): Promise<ManyChatTag[]> {
    return this.request<ManyChatTag[]>("/fb/page/getTags");
  }

  /** `GET /fb/page/getFlows` — populates the flow picker in the automation builder (spec 5.4). */
  async getFlows(): Promise<ManyChatFlow[]> {
    return this.request<ManyChatFlow[]>("/fb/page/getFlows");
  }
}
