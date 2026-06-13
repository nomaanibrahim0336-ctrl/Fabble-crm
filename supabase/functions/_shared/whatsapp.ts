// Minimal WhatsApp Cloud API client, ported from packages/shared/src/whatsapp.ts.
// Only the pieces needed by Edge Function jobs (sendText) are included.

const GRAPH_API_BASE_URL = "https://graph.facebook.com/v21.0";

export interface WhatsAppCredentials {
  token: string;
  phone_number_id: string;
  waba_id: string;
  summary_recipient_phone?: string;
}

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

  /** `POST /{phone_number_id}/messages` — free-form text, only valid inside the 24h window. */
  async sendText(to: string, body: string): Promise<{ id: string }> {
    const result = await this.post<{ messages: { id: string }[] }>(`${this.phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { body },
    });
    const message = result.messages?.[0];
    if (!message) throw new Error("WhatsApp API response missing message id.");
    return message;
  }
}
