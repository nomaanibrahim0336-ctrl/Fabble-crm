import { redirect } from "next/navigation";
import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";

import { AutomationActivityFeed } from "./automation-activity-feed";

export const metadata = { title: "Automation Activity" };
export const dynamic = "force-dynamic";

/** Settings → Automation Activity: unified, auto-refreshing feed of every automation run — generic rules and the Order Fulfillment Automation together. */
export default async function AutomationActivityPage() {
  const auth = await getCurrentProfile();
  if (!auth) redirect("/login");
  if (!can(auth.profile.role, "view")) redirect("/settings");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Automation Activity"
        description="What your automations have been doing, in one place — best for keeping an eye on things during business hours."
      />
      <AutomationActivityFeed />
    </div>
  );
}
