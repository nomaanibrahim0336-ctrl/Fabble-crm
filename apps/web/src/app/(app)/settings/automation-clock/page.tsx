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
        description="Global scanner intervals for no-confirmation, abandoned cart, fulfillment sweep, stranded webhooks, daily summary, and hourly/daily rule ticks."
      />
      <AutomationClockForm />
    </div>
  );
}
