"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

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

  const [postexConnectPickupOptions, setPostexConnectPickupOptions] = React.useState<
    { addressCode: string; cityName: string; address: string }[]
  >([]);
  const [postexInlineAddresses, setPostexInlineAddresses] = React.useState<
    { addressCode: string; cityName: string; address: string }[]
  >([]);
  const [postexPickupLoading, setPostexPickupLoading] = React.useState(false);
  const [postexConnectPickupError, setPostexConnectPickupError] = React.useState<string | null>(null);
  /** Connected PostEx card: live warehouse list + saved code (Integrations panel). */
  const [postexInlineCode, setPostexInlineCode] = React.useState("");
  const [postexInlineSaving, setPostexInlineSaving] = React.useState(false);
  const [postexInlineLoaded, setPostexInlineLoaded] = React.useState(false);
  const [postexInlineError, setPostexInlineError] = React.useState<string | null>(null);

  const postexConnected = integrations.some((i) => i.provider === "postex" && i.status === "connected");

  const appOrigin = typeof window !== "undefined" ? window.location.origin : "";

  async function persistPostExPickupCode(code: string): Promise<{ ok: boolean; error?: string }> {
    const trimmed = code.trim();
    if (!trimmed) return { ok: false, error: "Select a pickup warehouse." };
    const result = await postJson("/api/integrations/postex/pickup-code", {
      pickup_address_code: trimmed,
    });
    if (!result.ok) return { ok: false, error: result.error ?? "Failed to save pickup warehouse." };
    return { ok: true };
  }

  async function loadPostExInlineSettings() {
    setPostexInlineError(null);
    setPostexPickupLoading(true);
    try {
      const response = await fetch("/api/integrations/postex/pickup-settings");
      const payload = (await response.json().catch(() => null)) as {
        pickup_address_code?: string | null;
        addresses?: { addressCode: string; cityName: string; address: string }[];
        error?: { message?: string };
      } | null;
      if (!response.ok) {
        setPostexInlineError(payload?.error?.message ?? "Could not load PostEx pickup settings.");
        setPostexInlineAddresses([]);
        setPostexInlineCode("");
        return;
      }
      const addresses = payload?.addresses ?? [];
      setPostexInlineAddresses(addresses);
      const saved = payload?.pickup_address_code?.trim() ?? "";
      setPostexInlineCode(saved || addresses[0]?.addressCode || "");
      setPostexInlineLoaded(true);
    } catch {
      setPostexInlineError("Network error — please try again.");
    } finally {
      setPostexPickupLoading(false);
    }
  }

  React.useEffect(() => {
    if (!postexConnected) {
      setPostexInlineLoaded(false);
      setPostexInlineAddresses([]);
      setPostexInlineCode("");
      return;
    }
    void loadPostExInlineSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when connection toggles
  }, [postexConnected]);

  async function onPostExInlinePickupChange(nextCode: string) {
    setPostexInlineCode(nextCode);
    setPostexInlineError(null);
    setPostexInlineSaving(true);
    const result = await persistPostExPickupCode(nextCode);
    setPostexInlineSaving(false);
    if (!result.ok) {
      setPostexInlineError(result.error ?? "Failed to save pickup warehouse.");
      return;
    }
    toast.success("Pickup warehouse updated.");
    router.refresh();
  }

  async function loadPostExPickupAddresses() {
    const token = (formValues.token ?? "").trim();
    if (!token) {
      setPostexConnectPickupError("Enter your API token first.");
      return;
    }
    setPostexConnectPickupError(null);
    setPostexPickupLoading(true);
    const result = await postJson("/api/integrations/postex/pickup-addresses", { token });
    setPostexPickupLoading(false);
    if (!result.ok) {
      setPostexConnectPickupError(result.error ?? "Failed to load pickup addresses.");
      setPostexConnectPickupOptions([]);
      return;
    }
    const addresses = (result.data?.addresses as typeof postexConnectPickupOptions | undefined) ?? [];
    setPostexConnectPickupOptions(addresses);
    if (addresses.length === 1 && addresses[0]?.addressCode) {
      setFormValues((prev) => ({ ...prev, pickup_address_code: addresses[0]!.addressCode }));
    } else if (addresses.length > 1 && !(formValues.pickup_address_code ?? "").trim() && postexInlineCode.trim()) {
      setFormValues((prev) => ({ ...prev, pickup_address_code: postexInlineCode.trim() }));
    }
  }

  React.useEffect(() => {
    if (connectTarget?.provider !== "postex") return;
    const token = (formValues.token ?? "").trim();
    if (token.length < 12) return;
    const timer = window.setTimeout(() => {
      void loadPostExPickupAddresses();
    }, 500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounced token fetch only
  }, [connectTarget?.provider, formValues.token]);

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

  async function run(
    provider: string,
    action: () => Promise<{ ok: boolean; error?: string }>,
    successMessage: string,
  ) {
    setError(null);
    setPending(provider);
    const result = await action();
    if (!result.ok) setError(result.error ?? "Something went wrong.");
    setPending(null);
    if (result.ok) {
      toast.success(successMessage);
      router.refresh();
    }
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
      void run(
        integration.provider,
        () =>
          postJson(`/api/integrations/${integration.provider}/connect`, {
            credentials: {},
          }),
        `${integration.display_name} connected.`,
      );
      return;
    }
    setFormError(null);
    const savedPickup =
      integration.provider === "postex" && postexInlineCode.trim() ? postexInlineCode.trim() : "";
    setFormValues(savedPickup ? { pickup_address_code: savedPickup } : {});
    setPostexConnectPickupOptions([]);
    setPostexConnectPickupError(null);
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
    if (connectTarget.provider === "postex") {
      void loadPostExInlineSettings();
    }
    toast.success(`${connectTarget.display_name} connected.`);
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
                    Leopards Push API (LCS): POST{" "}
                    <span className="font-mono text-foreground">{appOrigin}/api/webhooks/leopards</span> with header{" "}
                    <span className="font-mono text-foreground">X-Leopards-Secret</span> matching your saved webhook
                    secret (ECOM portal Push API settings).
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
                {isConnected && integration.provider === "postex" && (
                  <div className="mt-3 space-y-2 rounded-md border border-dashed p-3 text-xs">
                    <p className="font-medium text-foreground">Pickup warehouse</p>
                    {postexPickupLoading && !postexInlineLoaded ? (
                      <p className="text-muted-foreground">Loading from PostEx…</p>
                    ) : postexInlineAddresses.length === 0 ? (
                      <p className="text-muted-foreground">
                        No pickup addresses returned. Add one in PostEx, then refresh this page.
                      </p>
                    ) : (
                      <>
                        <Select
                          id={`postex-inline-pickup-${integration.provider}`}
                          value={postexInlineCode}
                          disabled={postexInlineSaving || postexPickupLoading}
                          onChange={(e) => void onPostExInlinePickupChange(e.target.value)}
                        >
                          <option value="">Select a warehouse…</option>
                          {postexInlineAddresses.map((a) => (
                            <option key={a.addressCode} value={a.addressCode}>
                              {a.addressCode} — {a.cityName}
                            </option>
                          ))}
                        </Select>
                        {postexInlineCode ? (
                          <p className="text-muted-foreground">
                            Used for booking and load sheets:{" "}
                            <span className="text-foreground">
                              {postexInlineAddresses.find((a) => a.addressCode === postexInlineCode)?.address ?? "—"}
                            </span>
                          </p>
                        ) : null}
                        {postexInlineSaving ? (
                          <p className="text-muted-foreground">Saving…</p>
                        ) : (
                          <p className="text-muted-foreground">Changes save automatically for Courier booking and load sheets.</p>
                        )}
                      </>
                    )}
                    {postexInlineError && integration.provider === "postex" && (
                      <p className="text-destructive">{postexInlineError}</p>
                    )}
                  </div>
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
                      run(
                        integration.provider,
                        () => postJson(`/api/integrations/${integration.provider}/sync`),
                        `${integration.display_name} sync started.`,
                      )
                    }
                  >
                    Sync now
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
                      run(
                        integration.provider,
                        () =>
                          postJson(
                            `/api/integrations/${integration.provider}/disconnect`,
                          ),
                        `${integration.display_name} disconnected.`,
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
                    <Label htmlFor="connect-pickup_address_code">Pickup warehouse</Label>
                    {postexPickupLoading && postexConnectPickupOptions.length === 0 ? (
                      <p className="text-sm text-muted-foreground">Loading warehouses from PostEx…</p>
                    ) : null}
                    {postexConnectPickupOptions.length > 0 ? (
                      <Select
                        id="connect-pickup_address_code"
                        value={formValues.pickup_address_code ?? ""}
                        onChange={(e) => setFormValues((prev) => ({ ...prev, pickup_address_code: e.target.value }))}
                        required
                      >
                        <option value="">Select a pickup address…</option>
                        {postexConnectPickupOptions.map((a) => (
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
                        placeholder="Enter API token above — warehouses load automatically"
                        value={formValues.pickup_address_code ?? ""}
                        onChange={(e) =>
                          setFormValues((prev) => ({ ...prev, pickup_address_code: e.target.value }))
                        }
                      />
                    )}
                    {(formValues.pickup_address_code ?? "").trim() && postexConnectPickupOptions.length > 0 ? (
                      <p className="text-xs text-muted-foreground">
                        Full address:{" "}
                        <span className="text-foreground">
                          {postexConnectPickupOptions.find((a) => a.addressCode === formValues.pickup_address_code)
                            ?.address ?? "—"}
                        </span>
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={postexPickupLoading || !(formValues.token ?? "").trim()}
                        onClick={() => void loadPostExPickupAddresses()}
                      >
                        {postexPickupLoading ? "Loading…" : "Refresh list"}
                      </Button>
                    </div>
                    {postexConnectPickupError && <p className="text-sm text-destructive">{postexConnectPickupError}</p>}
                    <p className="text-xs text-muted-foreground">
                      Warehouses load automatically after you enter your API token. If you have only one warehouse, it
                      is selected for you when you connect.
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
                    <p className="text-xs text-muted-foreground">
                      Must match PostEx Integration Guide → Webhook Configuration (header{" "}
                      <span className="font-mono">X-PostEx-Secret</span>). Required for live status updates from
                      PostEx.
                    </p>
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
