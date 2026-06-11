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
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.ok) return { ok: true };
    const payload = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return {
      ok: false,
      error: payload?.error?.message ?? `Request failed (${response.status}).`,
    };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}

export function IntegrationsGrid({
  integrations,
}: {
  integrations: IntegrationSummary[];
}) {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<string | null>(null);
  const [connectTarget, setConnectTarget] =
    React.useState<IntegrationSummary | null>(null);
  const [formValues, setFormValues] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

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
    if (integration.auth_type === "oauth2") {
      // OAuth redirect flow ships in a later step — surface the API's answer.
      void run(integration.provider, () =>
        postJson(`/api/integrations/${integration.provider}/connect`, {
          credentials: {},
        }),
      );
      return;
    }
    setFormError(null);
    setFormValues({});
    setConnectTarget(integration);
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
              </CardContent>
              <CardFooter className="gap-2 pt-0">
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
              {connectTarget.fields.map((field) => (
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
                    required
                  />
                </div>
              ))}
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
    </div>
  );
}
