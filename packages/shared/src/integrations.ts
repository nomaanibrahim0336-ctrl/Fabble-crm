/**
 * Integration provider registry (spec sections 4.2, 5, 6.9).
 *
 * Single source of truth shared by the API routes, the Settings →
 * Integrations UI, and (later) the worker sync jobs. Mirrors the CHECK
 * constraints on `public.integrations`.
 */

export const PROVIDERS = [
  "shopify",
  "meta_ads",
  "whatsapp",
  "manychat",
  "leopards",
  "tcs",
  "postex",
  "trax",
  "website",
] as const;

export type Provider = (typeof PROVIDERS)[number];

export function isProvider(value: unknown): value is Provider {
  return (
    typeof value === "string" &&
    (PROVIDERS as readonly string[]).includes(value)
  );
}

export const INTEGRATION_STATUSES = [
  "connected",
  "disconnected",
  "error",
  "expired",
] as const;

export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

export const INTEGRATION_AUTH_TYPES = ["oauth2", "api_key", "token"] as const;

export type IntegrationAuthType = (typeof INTEGRATION_AUTH_TYPES)[number];

/** One input rendered in the generic Connect form for a provider. */
export interface CredentialField {
  /** JSON key stored (encrypted) in the credentials object. */
  key: string;
  /** Human label shown in the Connect form. */
  label: string;
  placeholder?: string;
  /** Render as a password input (masked). Defaults to true for safety. */
  secret?: boolean;
  /** When true, the Connect form's validation schema allows this field to be left blank. */
  optional?: boolean;
}

export interface ProviderConfig {
  displayName: string;
  /** Short description shown on the integration card. */
  description: string;
  authType: IntegrationAuthType;
  /**
   * Credential fields collected by the generic Connect form. Empty for
   * oauth2 providers — their connect flow is a redirect, implemented in a
   * later step.
   */
  fields: CredentialField[];
}

/**
 * Per-provider auth + connect-form configuration (spec section 5).
 * To add a new key/token provider, add its row here — the Connect dialog,
 * connect API validation, and encryption all derive from this map.
 */
export const PROVIDER_CONFIG: Record<Provider, ProviderConfig> = {
  shopify: {
    displayName: "Shopify",
    description: "Orders, products, inventory and customers from your store.",
    authType: "oauth2",
    fields: [], // OAuth 2.0 flow (spec 5.1) — implemented in a later step.
  },
  meta_ads: {
    displayName: "Meta Ads",
    description: "Campaign performance, spend and True ROAS attribution.",
    authType: "oauth2",
    fields: [], // Facebook Login OAuth (spec 5.2) — implemented in a later step.
  },
  whatsapp: {
    displayName: "WhatsApp Business",
    description: "Cloud API inbox, templates and automations.",
    authType: "token",
    // Manual path B (spec 5.3): System User permanent token from Business
    // Manager. Embedded Signup (OAuth-ish) may be added later.
    fields: [
      { key: "token", label: "Permanent access token", secret: true },
      {
        key: "phone_number_id",
        label: "Phone number ID",
        placeholder: "1234567890",
        secret: false,
      },
      {
        key: "waba_id",
        label: "WhatsApp Business Account ID",
        placeholder: "1234567890",
        secret: false,
      },
      {
        key: "summary_recipient_phone",
        label: "Daily summary recipient (optional)",
        placeholder: "+923001234567 — owner's WhatsApp number for the daily summary",
        secret: false,
      },
    ],
  },
  manychat: {
    displayName: "ManyChat",
    description: "Instagram/Facebook DM flows, tags and broadcasts.",
    authType: "api_key",
    fields: [
      {
        key: "api_key",
        label: "API key",
        placeholder: "From ManyChat → Settings → API",
        secret: true,
      },
      {
        key: "webhook_secret",
        label: "Inbound webhook secret",
        placeholder: "Shared secret — set the same value as the X-Hub-Secret header in your ManyChat flows",
        secret: true,
      },
    ],
  },
  leopards: {
    displayName: "Leopards Courier",
    description: "Book, track and reconcile COD shipments.",
    authType: "api_key",
    fields: [
      { key: "api_key", label: "API key", secret: true },
      { key: "api_password", label: "API password", secret: true },
      {
        key: "webhook_secret",
        label: "Push API webhook secret (optional)",
        placeholder: "Shared secret — paste the same value into the Push API Header field on Leopards' portal",
        secret: true,
        optional: true,
      },
    ],
  },
  tcs: {
    displayName: "TCS",
    description: "Book, track and reconcile COD shipments.",
    authType: "api_key",
    fields: [
      { key: "client_id", label: "Client ID", secret: false },
      { key: "client_secret", label: "Client secret", secret: true },
    ],
  },
  postex: {
    displayName: "PostEx",
    description: "Book, track and reconcile COD shipments.",
    authType: "token",
    fields: [
      { key: "token", label: "API token", secret: true },
      {
        key: "pickup_address_code",
        label: "Pickup address code",
        placeholder: "Load addresses after entering your token, or paste from PostEx",
        secret: false,
        optional: true,
      },
      {
        key: "webhook_secret",
        label: "Webhook secret (optional)",
        placeholder: "Set PostEx header key to X-PostEx-Secret and paste the same value here.",
        secret: true,
        optional: true,
      },
    ],
  },
  trax: {
    displayName: "Trax",
    description: "Book, track and reconcile COD shipments.",
    authType: "api_key",
    fields: [{ key: "api_key", label: "API key", secret: true }],
  },
  website: {
    displayName: "Website",
    description: "Attribution pixel and inbound order/customer events.",
    authType: "api_key",
    fields: [
      {
        key: "api_key",
        label: "Inbound API key",
        placeholder: "Shared secret for /api/inbound/website/*",
        secret: true,
      },
    ],
  },
};
