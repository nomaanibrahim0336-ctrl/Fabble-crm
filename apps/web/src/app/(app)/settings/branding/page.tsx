import { redirect } from "next/navigation";
import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";
import { getBranding } from "@/lib/branding";

import { BrandingForm } from "./branding-form";
import { ThemePicker } from "./theme-picker";

export const metadata = { title: "Branding" };
export const dynamic = "force-dynamic";

/** Settings → Branding (owner only): workspace name, tagline and logo. */
export default async function BrandingSettingsPage() {
  const auth = await getCurrentProfile();
  if (!auth) redirect("/login");
  if (!can(auth.profile.role, "integrations.manage")) redirect("/settings");

  const branding = await getBranding();

  return (
    <div className="space-y-6">
      <PageHeader
        title="Branding"
        description="Customize your workspace name, tagline, logo, dashboard background and theme."
      />
      <div className="max-w-2xl">
        <ThemePicker />
      </div>
      <BrandingForm
        initialName={branding.appName}
        initialTagline={branding.tagline}
        initialLogoUrl={branding.logoUrl}
        initialBackgroundImageUrl={branding.backgroundImageUrl}
        initialBackgroundOpacity={branding.backgroundOpacity}
        initialDashboardLogoSizePx={branding.dashboardLogoSizePx}
      />
    </div>
  );
}
