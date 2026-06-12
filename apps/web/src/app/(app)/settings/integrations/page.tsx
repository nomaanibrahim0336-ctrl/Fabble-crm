import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getCurrentProfile } from "@/lib/auth";
import { listIntegrations } from "@/lib/integrations";
import { createClient } from "@/lib/supabase/server";

import { IntegrationsGrid } from "./integrations-grid";

export const metadata = { title: "Integrations" };
export const dynamic = "force-dynamic";

/**
 * Settings → Integrations (spec 5 intro + 6.9): one card per provider with
 * connection status, connected account, last sync time and
 * Connect / Reconnect / Disconnect / Sync actions.
 *
 * Owner-only (`integrations.manage`, spec 7) — same three layers as the rest
 * of the app: RLS on `integrations`, `requireRole` on the API routes, and
 * the "No access" card here.
 */
export default async function IntegrationsPage({
  searchParams,
}: {
  searchParams?: {
    shopify?: string;
    shopify_error?: string;
    meta_ads?: string;
    meta_ads_error?: string;
  };
}) {
  const auth = await getCurrentProfile();
  // (app)/layout.tsx already redirected anonymous visitors.
  if (!auth) return null;

  if (!can(auth.profile.role, "integrations.manage")) {
    return (
      <div className="space-y-6">
        <PageHeader title="Integrations" />
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">No access</CardTitle>
            <CardDescription>
              Only the workspace owner can connect or disconnect integrations.
              Ask your owner if a provider needs to be set up.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const integrations = await listIntegrations(createClient());

  // Outcome of the Shopify / Meta Ads OAuth callback redirects (one-shot banner).
  const notice =
    searchParams?.shopify === "connected"
      ? ({ kind: "success", message: "Shopify connected successfully." } as const)
      : searchParams?.shopify_error
        ? ({ kind: "error", message: searchParams.shopify_error } as const)
        : searchParams?.meta_ads === "connected"
          ? ({ kind: "success", message: "Meta Ads connected successfully." } as const)
          : searchParams?.meta_ads_error
            ? ({ kind: "error", message: searchParams.meta_ads_error } as const)
            : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Integrations"
        description="Connect Shopify, Meta, WhatsApp and courier accounts. Credentials are encrypted at rest and never leave the server."
      />
      <IntegrationsGrid integrations={integrations} notice={notice} />
    </div>
  );
}
