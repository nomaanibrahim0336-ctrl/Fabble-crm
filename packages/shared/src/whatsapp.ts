/**
 * WhatsApp Cloud API client and helpers (spec 5.3 / 6.5). Shared between
 * apps/web (sending replies, connect validation) and apps/worker (processing
 * inbound webhooks, resolving media).
 */

const GRAPH_API_BASE_URL = "https://graph.facebook.com/v21.0";

/** Customer-service window: free-form replies are only allowed within this window of the last inbound message. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

/** True when `lastInboundAt` is within the 24h customer-service window (spec 5.3). */
export function isWithinWhatsAppWindow(lastInboundAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!lastInboundAt) return false;
  const last = new Date(lastInboundAt).getTime();
  if (Number.isNaN(last)) return false;
  return now.getTime() - last < WHATSAPP_WINDOW_MS;
}

/** Milliseconds remaining in the 24h window, clamped to 0. */
export function whatsAppWindowRemainingMs(lastInboundAt: string | null | undefined, now: Date = new Date()): number {
  if (!lastInboundAt) return 0;
  const last = new Date(lastInboundAt).getTime();
  if (Number.isNaN(last)) return 0;
  return Math.max(0, WHATSAPP_WINDOW_MS - (now.getTime() - last));
}

export interface WhatsAppCredentials {
  token: string;
  phone_number_id: string;
  waba_id: string;
}

export interface WhatsAppTemplateComponent {
  type: string;
  parameters: { type: string; text: string }[];
}

/**
 * Minimal WhatsApp Cloud API client (spec 5.3). Sends text/template messages
 * via `POST /{phone_number_id}/messages` and validates credentials via
 * `GET /{phone_number_id}`.
 */
export class WhatsAppClient {
  constructor(
    private readonly token: string,
    private readonly phoneNumberId: string,
  ) {}

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const response = await fetch(`${GRAPH_API_BASE_URL}/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const json = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
    if (!response.ok || json === null) {
      throw new Error(json?.error?.message ?? `WhatsApp API request to ${path} failed (${response.status}).`);
    }
    return json;
  }

  /** `GET /{phone_number_id}` — validates the token + phone number id (spec 5.3 Path B). */
  async getPhoneNumberInfo(): Promise<{ display_phone_number: string; verified_name: string }> {
    const response = await fetch(
      `${GRAPH_API_BASE_URL}/${this.phoneNumberId}?fields=display_phone_number,verified_name`,
      { headers: { Authorization: `Bearer ${this.token}` } },
    );
    const json = (await response.json().catch(() => null)) as
      | { display_phone_number?: string; verified_name?: string; error?: { message?: string } }
      | null;
    if (!response.ok || json === null) {
      throw new Error(json?.error?.message ?? `Failed to verify the WhatsApp phone number id (${response.status}).`);
    }
    return {
      display_phone_number: json.display_phone_number ?? "",
      verified_name: json.verified_name ?? "",
    };
  }

  /** `GET /{media_id}` — resolves a short-lived media URL + mime type for an inbound media message (spec 13.3). */
  async getMediaUrl(mediaId: string): Promise<{ url: string; mimeType: string | null }> {
    const response = await fetch(`${GRAPH_API_BASE_URL}/${mediaId}`, {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    const json = (await response.json().catch(() => null)) as
      | { url?: string; mime_type?: string; error?: { message?: string } }
      | null;
    if (!response.ok || json === null || !json.url) {
      throw new Error(json?.error?.message ?? `Failed to resolve WhatsApp media ${mediaId} (${response.status}).`);
    }
    return { url: json.url, mimeType: json.mime_type ?? null };
  }

  /** Downloads media bytes from a Graph API media URL (requires the same bearer token). */
  async downloadMedia(url: string): Promise<Buffer> {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${this.token}` } });
    if (!response.ok) {
      throw new Error(`Failed to download WhatsApp media (${response.status}).`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  /** `POST /{phone_number_id}/messages` — free-form text, only valid inside the 24h window (spec 5.3). */
  async sendText(to: string, body: string): Promise<{ id: string }> {
    const result = await this.post<{ messages: { id: string }[] }>(`${this.phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { body },
    });
    return requireFirstMessage(result.messages);
  }

  /** `POST /{phone_number_id}/messages` — approved template, sendable outside the 24h window (spec 5.3). */
  async sendTemplate(
    to: string,
    name: string,
    language: string,
    components: WhatsAppTemplateComponent[] = [],
  ): Promise<{ id: string }> {
    const result = await this.post<{ messages: { id: string }[] }>(`${this.phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "template",
      template: {
        name,
        language: { code: language },
        ...(components.length > 0 ? { components } : {}),
      },
    });
    return requireFirstMessage(result.messages);
  }
}

/** Graph API always returns at least one element on success; this narrows the type for `noUncheckedIndexedAccess`. */
function requireFirstMessage(messages: { id: string }[]): { id: string } {
  const message = messages[0];
  if (!message) {
    throw new Error("WhatsApp API response did not include a message id.");
  }
  return message;
}
