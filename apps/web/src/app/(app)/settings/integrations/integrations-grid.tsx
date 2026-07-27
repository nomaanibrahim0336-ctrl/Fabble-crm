"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
// Type-only import: no @fabble/shared runtime code in the client bundle.
import type { IntegrationSummary } from "@/lib/integrations";

const STATUS_BADGE: Record<
  IntegrationSummary["status"],
  { label: string; className: string }
> = {
  connected: {
    label: "Connected",
    className: "border-transparent bg-emerald-100 text-emerald-800",
  },
  disconnected: {
    label: "Disconnected",
    className: "border-transparent bg-muted text-muted-foreground",
  },
  error: {
    label: "Error",
    className: "border-transparent bg-red-100 text-red-800",
  },
  expired: {
    label: "Expired",
    className: "border-transparent bg-orange-100 text-orange-800",
  },
};

function formatTimestamp(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

async function postJson(
  url: string,
  body?: unknown,
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (response.ok) return { ok: true, data: payload ?? undefined };
    const errorMessage = (payload?.error as { message?: string } | undefined)
      ?.message;
    return {
      ok: false,
      error: errorMessage ?? `Request failed (${response.status}).`,
    };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}

export function IntegrationsGrid({
  integrations,
  notice = null,
}: {
  integrations: IntegrationSummary[];
  /** One-shot OAuth callback outcome banner (from the redirect query). */
  notice?: { kind: "success" | "error"; message: string } | null;
}) {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<string | null>(null);
  const [connectTarget, setConnectTarget] =
    React.useState<IntegrationSummary | null>(null);
  const [formValues, setFormValues] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  // Shopify OAuth dialog (shop domain → redirect to Shopify consent screen).
  const [shopifyOpen, setShopifyOpen] = React.useState(false);
  const [shopDomain, setShopDomain] = React.useState("");
  const [shopifyError, setShopifyError] = React.useState<string | null>(null);
  const [shopifySubmitting, setShopifySubmitting] = React.useState(false);
  // Per-provider "Test connection" result (null = never tested this session).
  const [testResult, setTestResult] = React.useState<
    Record<string, { ok: boolean; message: string }>
  >({});
  const [testingProvider, setTestingProvider] = React.useState<string | null>(null);

  const [postexPickupOptions, setPostexPickupOptions] = React.useState<
    { addressCode: string; cityName: string; address: string }[]
  >([]);
  const [postexPickupLoading, setPostexPickupLoading] = React.useState(false);
  const [postexPickupError, setPostexPickupError] = React.useState<string | null>(null);
  const [postexPickupDialogOpen, setPostexPickupDialogOpen] = React.useState(false);
  const [postexSavedPickupCode, setPostexSavedPickupCode] = React.useState("");
  const [postexSavedPickupSaving, setPostexSavedPickupSaving] = React.useState(false);

  const appOrigin = typeof window !== "undefined" ? window.location.origin : "";

  async function loadPostExPickupAddresses() {
    const token = (formValues.token ?? "").trim();
    if (!token) {
      setPostexPickupError("Enter your API token first.");
      return;
    }
    setPostexPickupError(null);
    setPostexPickupLoading(true);
    const result = await postJson("/api/integrations/postex/pickup-addresses", { token });
    setPostexPickupLoading(false);
    if (!result.ok) {
      setPostexPickupError(result.error ?? "Failed to load pickup addresses.");
      setPostexPickupOptions([]);
      return;
    }
    const addresses = (result.data?.addresses as typeof postexPickupOptions | undefined) ?? [];
    setPostexPickupOptions(addresses);
    if (addresses.length === 1 && addresses[0]?.addressCode) {
      setFormValues((prev) => ({ ...prev, pickup_address_code: addresses[0]!.addressCode }));
    }
  }

  async function openPostExPickupDialog() {
    setPostexPickupError(null);
    setPostexSavedPickupCode("");
    setPostexPickupDialogOpen(true);
    setPostexPickupLoading(true);
    try {
      const response = await fetch("/api/courier/account");
      const payload = (await response.json().catch(() => null)) as {
        postex_pickup_addresses?: { addressCode: string; cityName: string; address: string }[];
        error?: { message?: string };
      } | null;
      if (!response.ok) {
        setPostexPickupError(payload?.error?.message ?? "Could not load PostEx pickup addresses.");
        setPostexPickupOptions([]);
        return;
      }
      const addresses = payload?.postex_pickup_addresses ?? [];
      setPostexPickupOptions(addresses);
      if (addresses.length === 1 && addresses[0]?.addressCode) {
        setPostexSavedPickupCode(addresses[0].addressCode);
      }
    } catch {
      setPostexPickupError("Network error — please try again.");
    } finally {
      setPostexPickupLoading(false);
    }
  }

  async function savePostExPickupCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!postexSavedPickupCode.trim()) {
      setPostexPickupError("Select a pickup address code.");
      return;
    }
    setPostexPickupError(null);
    setPostexSavedPickupSaving(true);
    const result = await postJson("/api/integrations/postex/pickup-code", {
      pickup_address_code: postexSavedPickupCode.trim(),
    });
    setPostexSavedPickupSaving(false);
    if (!result.ok) {
      setPostexPickupError(result.error ?? "Failed to save pickup address code.");
      return;
    }
    setPostexPickupDialogOpen(false);
    router.refresh();
  }

  async function testConnection(provider: string) {
    setTestingProvider(provider);
    setTestResult((prev) => {
      const next = { ...prev };
      delete next[provider];
      return next;
    });
    const result = await postJson(`/api/integrations/${provider}/test`);
    const detail = (result.data?.detail as string | undefined) ?? undefined;
    const unverified = result.data?.unverified === true;
    setTestResult((prev) => ({
      ...prev,
      [provider]: result.ok
        ? { ok: true, message: `${unverified ? "⚠ " : "✓ "}${detail ?? "Connection OK."}` }
        : { ok: false, message: `✕ ${result.error ?? "Connection test failed."}` },
    }));
    setTestingProvider(null);
  }

  const unhealthy = integrations.filter(
    (i) => i.status === "error" || i.status === "expired",
  );

  async function run(provider: string, action: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    setPending(provider);
    const result = await action();
    if (!result.ok) setError(result.error ?? "Something went wrong.");
    setPending(null);
    if (result.ok) router.refresh();
  }

  function openConnect(integration: IntegrationSummary) {
    if (integration.provider === "shopify") {
      // Shopify OAuth (spec 5.1): collect the shop domain, then redirect the
      // browser to the authorize URL returned by the connect endpoint.
      setShopifyError(null);
      setShopDomain("");
      setShopifyOpen(true);
      return;
    }
    if (integration.provider === "meta_ads") {
      // Meta OAuth (spec 5.2): redirect the browser to the Facebook Login
      // dialog returned by the connect endpoint.
      void (async () => {
        setError(null);
        setPending(integration.provider);
        const result = await postJson(`/api/integrations/${integration.provider}/connect`, {});
        const redirectUrl =
          typeof result.data?.redirect_url === "string" ? result.data.redirect_url : null;
        if (!result.ok || !redirectUrl) {
          setError(result.error ?? "Failed to start the Meta connection.");
          setPending(null);
          return;
        }
        window.location.href = redirectUrl;
      })();
      return;
    }
    if (integration.auth_type === "oauth2") {
      void run(integration.provider, () =>
        postJson(`/api/integrations/${integration.provider}/connect`, {
          credentials: {},
        }),
      );
      return;
    }
    setFormError(null);
    setFormValues({});
    setPostexPickupOptions([]);
    setPostexPickupError(null);
    setConnectTarget(integration);
  }

  async function submitShopifyConnect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setShopifyError(null);
    setShopifySubmitting(true);
    const result = await postJson("/api/integrations/shopify/connect", {
      shop_domain: shopDomain.trim(),
    });
    const redirectUrl =
      typeof result.data?.redirect_url === "string"
        ? result.data.redirect_url
        : null;
    if (!result.ok || !redirectUrl) {
      setShopifySubmitting(false);
      setShopifyError(
        result.error ?? "Shopify did not return a redirect URL — try again.",
      );
      return;
    }
    // Keep the spinner on: the whole page navigates to Shopify now.
    window.location.assign(redirectUrl);
  }

  async function submitConnect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connectTarget) return;
    setFormError(null);
    setSubmitting(true);
    const credentials: Record<string, string> = {};
    for (const field of connectTarget.fields) {
      credentials[field.key] = (formValues[field.key] ?? "").trim();
    }
    const result = await postJson(
      `/api/integrations/${connectTarget.provider}/connect`,
      { credentials },
    );
    setSubmitting(false);
    if (!result.ok) {
      setFormError(result.error ?? "Something went wrong.");
      return;
    }
    setConnectTarget(null);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {notice && (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={
            notice.kind === "success"
              ? "rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
              : "rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          }
        >
          {notice.message}
        </div>
      )}

      {unhealthy.length > 0 && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span className="font-semibold">Attention needed:</span>{" "}
          {unhealthy
            .map(
              (i) =>
                `${i.display_name} is ${i.status === "expired" ? "expired — reconnect to refresh access" : "reporting an error"}`,
            )
            .join("; ")}
          .
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {integrations.map((integration) => {
          const badge = STATUS_BADGE[integration.status];
          const isPending = pending === integration.provider;
          const isConnected = integration.status === "connected";
          const needsReconnect =
            integration.status === "error" || integration.status === "expired";

          return (
            <Card key={integration.provider} className="flex flex-col">
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-2">
                  <CardTitle className="text-lg">
                    {integration.display_name}
                  </CardTitle>
                  <Badge className={badge.className}>{badge.label}</Badge>
                </div>
                <CardDescription>{integration.description}</CardDescription>
              </CardHeader>
              <CardContent className="flex-1 space-y-1 pb-3 text-sm text-muted-foreground">
                <p>
                  Account:{" "}
                  <span className="text-foreground">
                    {integration.external_account_id ?? "—"}
                  </span>
                </p>
                <p>
                  Last sync:{" "}
                  <span className="text-foreground">
                    {formatTimestamp(integration.last_sync_at)}
                  </span>
                </p>
                {integration.last_error && (
                  <p className="text-destructive">{integration.last_error}</p>
                )}
                {isConnected && integration.provider === "leopards" && appOrigin && (
                  <p className="text-xs">
                    Leopards Push API: POST{" "}
                    <span className="font-mono text-foreground">{appOrigin}/api/webhooks/leopards</span> with the same
                    shared secret as in your saved webhook secret (Push API header on Leopards&apos; portal).
                  </p>
                )}
                {isConnected && integration.provider === "postex" && appOrigin && (
                  <p className="text-xs">
                    PostEx webhooks: POST{" "}
                    <span className="font-mono text-foreground">{appOrigin}/api/webhooks/postex</span> with header{" "}
                    <span className="font-mono text-foreground">X-PostEx-Secret</span> matching your saved webhook
                    secret.
                  </p>
                )}
              </CardContent>
              <CardFooter className="flex-wrap gap-2 pt-0">
                {integration.status === "disconnected" && (
                  <Button
                    size="sm"
                    disabled={isPending}
                    onClick={() => openConnect(integration)}
                  >
                    Connect
                  </Button>
                )}
                {needsReconnect && (
                  <Button
                    size="sm"
                    disabled={isPending}
                    onClick={() => openConnect(integration)}
                  >
                    Reconnect
                  </Button>
                )}
                {isConnected && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={isPending}
                    onClick={() =>
                      run(integration.provider, () =>
                        postJson(`/api/integrations/${integration.provider}/sync`),
                      )
                    }
                  >
                    Sync now
                  </Button>
                )}
                {isConnected && integration.provider === "postex" && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={isPending || postexPickupLoading}
                    onClick={() => void openPostExPickupDialog()}
                  >
                    Pickup address
                  </Button>
                )}
                {isConnected && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={isPending || testingProvider === integration.provider}
                    onClick={() => testConnection(integration.provider)}
                  >
                    {testingProvider === integration.provider ? "Testing…" : "Test connection"}
                  </Button>
                )}
                {(isConnected || needsReconnect) && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={isPending}
                    onClick={() =>
                      run(integration.provider, () =>
                        postJson(
                          `/api/integrations/${integration.provider}/disconnect`,
                        ),
                      )
                    }
                  >
                    Disconnect
                  </Button>
                )}
                {(() => {
                  const tr = testResult[integration.provider];
                  if (!tr) return null;
                  return (
                    <p className={`basis-full text-xs ${tr.ok ? "text-green-600" : "text-destructive"}`}>
                      {tr.message}
                    </p>
                  );
                })()}
              </CardFooter>
            </Card>
          );
        })}
      </div>

      <Dialog
        open={connectTarget !== null}
        onOpenChange={(open) => {
          if (!open) setConnectTarget(null);
        }}
      >
        {connectTarget && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Connect {connectTarget.display_name}</DialogTitle>
              <DialogDescription>
                Credentials are encrypted (AES-256-GCM) before they are stored
                and are never shown again.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitConnect} className="space-y-4">
              {connectTarget.provider === "postex" ? (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="connect-token">API token</Label>
                    <Input
                      id="connect-token"
                      type="password"
                      autoComplete="off"
                      value={formValues.token ?? ""}
                      onChange={(e) => setFormValues((prev) => ({ ...prev, token: e.target.value }))}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Label htmlFor="connect-pickup_address_code">Pickup address code</Label>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={postexPickupLoading}
                        onClick={() => void loadPostExPickupAddresses()}
                      >
                        {postexPickupLoading ? "Loading…" : "Load from PostEx"}
                      </Button>
                    </div>
                    {postexPickupOptions.length > 0 ? (
                      <Select
                        id="connect-pickup_address_code"
                        value={formValues.pickup_address_code ?? ""}
                        onChange={(e) => setFormValues((prev) => ({ ...prev, pickup_address_code: e.target.value }))}
                      >
                        <option value="">Select a pickup address…</option>
                        {postexPickupOptions.map((a) => (
                          <option key={a.addressCode} value={a.addressCode}>
                            {a.addressCode} — {a.cityName} ({a.address.slice(0, 40)}
                            {a.address.length > 40 ? "…" : ""})
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Input
                        id="connect-pickup_address_code"
                        type="text"
                        autoComplete="off"
                        placeholder="Load addresses after entering token, or paste from PostEx"
                        value={formValues.pickup_address_code ?? ""}
                        onChange={(e) =>
                          setFormValues((prev) => ({ ...prev, pickup_address_code: e.target.value }))
                        }
                      />
                    )}
                    {postexPickupError && <p className="text-sm text-destructive">{postexPickupError}</p>}
                    <p className="text-xs text-muted-foreground">
                      Required when your account has multiple pickup warehouses. If you have only one, connect can
                      auto-select it after validation.
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="connect-webhook_secret">Webhook secret (optional)</Label>
                    <Input
                      id="connect-webhook_secret"
                      type="password"
                      autoComplete="off"
                      placeholder="Set PostEx header key to X-PostEx-Secret and paste the same value here."
                      value={formValues.webhook_secret ?? ""}
                      onChange={(e) => setFormValues((prev) => ({ ...prev, webhook_secret: e.target.value }))}
                    />
                    {appOrigin ? (
                      <p className="text-xs text-muted-foreground">
                        Webhook URL: <span className="font-mono text-foreground">{appOrigin}/api/webhooks/postex</span>
                      </p>
                    ) : null}
                  </div>
                </>
              ) : (
                connectTarget.fields.map((field) => (
                  <div key={field.key} className="space-y-2">
                    <Label htmlFor={`connect-${field.key}`}>{field.label}</Label>
                    <Input
                      id={`connect-${field.key}`}
                      type={field.secret === false ? "text" : "password"}
                      autoComplete="off"
                      placeholder={field.placeholder}
                      value={formValues[field.key] ?? ""}
                      onChange={(e) =>
                        setFormValues((prev) => ({
                          ...prev,
                          [field.key]: e.target.value,
                        }))
                      }
                      required={!field.optional}
                    />
                  </div>
                ))
              )}
              {formError && (
                <p role="alert" className="text-sm text-destructive">
                  {formError}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setConnectTarget(null)}
                  disabled={submitting}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? "Connecting…" : "Connect"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>

      <Dialog
        open={postexPickupDialogOpen}
        onOpenChange={(open) => {
          if (!open && !postexSavedPickupSaving) setPostexPickupDialogOpen(open);
        }}
      >
        {postexPickupDialogOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>PostEx pickup address</DialogTitle>
              <DialogDescription>
                PostEx requires a valid warehouse pickup code for every booking. Choose the code shown in your PostEx
                merchant portal (same list as Courier → Billing).
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={savePostExPickupCode} className="space-y-4">
              {postexPickupLoading ? (
                <p className="text-sm text-muted-foreground">Loading pickup addresses from PostEx…</p>
              ) : postexPickupOptions.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No pickup addresses returned. Create one in PostEx or under Courier → Billing, then try again.
                </p>
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="postex-saved-pickup">Pickup address code</Label>
                  <Select
                    id="postex-saved-pickup"
                    value={postexSavedPickupCode}
                    onChange={(e) => setPostexSavedPickupCode(e.target.value)}
                    required
                  >
                    <option value="">Select a warehouse…</option>
                    {postexPickupOptions.map((a) => (
                      <option key={a.addressCode} value={a.addressCode}>
                        {a.addressCode} — {a.cityName} ({a.address.slice(0, 48)}
                        {a.address.length > 48 ? "…" : ""})
                      </option>
                    ))}
                  </Select>
                  {postexSavedPickupCode ? (
                    <p className="text-xs text-muted-foreground">
                      Full warehouse address (used for load sheets):{" "}
                      <span className="text-foreground">
                        {postexPickupOptions.find((a) => a.addressCode === postexSavedPickupCode)?.address ?? "—"}
                      </span>
                    </p>
                  ) : null}
                </div>
              )}
              {postexPickupError && (
                <p role="alert" className="text-sm text-destructive">
                  {postexPickupError}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setPostexPickupDialogOpen(false)}
                  disabled={postexSavedPickupSaving}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={postexSavedPickupSaving || postexPickupLoading || postexPickupOptions.length === 0}>
                  {postexSavedPickupSaving ? "Saving…" : "Save"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>

      <Dialog
        open={shopifyOpen}
        onOpenChange={(open) => {
          if (!open && !shopifySubmitting) setShopifyOpen(false);
        }}
      >
        {shopifyOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Connect Shopify</DialogTitle>
              <DialogDescription>
                Enter your shop domain. You will be sent to Shopify to approve
                access; webhooks are registered automatically once approved.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitShopifyConnect} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="shopify-shop-domain">Shop domain</Label>
                <Input
                  id="shopify-shop-domain"
                  type="text"
                  autoComplete="off"
                  placeholder="spunkstore.myshopify.com"
                  value={shopDomain}
                  onChange={(e) => setShopDomain(e.target.value)}
                  required
                />
              </div>
              {shopifyError && (
                <p role="alert" className="text-sm text-destructive">
                  {shopifyError}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShopifyOpen(false)}
                  disabled={shopifySubmitting}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={shopifySubmitting}>
                  {shopifySubmitting ? "Redirecting…" : "Continue to Shopify"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
