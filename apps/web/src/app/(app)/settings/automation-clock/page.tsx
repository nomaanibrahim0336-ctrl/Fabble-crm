import { redirect } from "next/navigation";
import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";

import { AutomationClockForm } from "./automation-clock-form";

export const metadata = { title: "Automation Clock" };
export const dynamic = "force-dynamic";

export default async function AutomationClockSettingsPage() {
  const auth = await getCurrentProfile();
  if (!auth) redirect("/login");
  if (!can(auth.profile.role, "automations.edit")) redirect("/settings");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Automation Clock"
        description="Data sync timings for Courier, Inbox, Meta Ads, and Shopify, plus scanner intervals for no-confirmation, abandoned cart, fulfillment, stranded webhooks, daily summary, and schedule ticks."
      />
      <AutomationClockForm />
    </div>
  );
}
