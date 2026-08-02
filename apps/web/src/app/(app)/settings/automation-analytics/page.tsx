import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";

import { AutomationAnalyticsClient } from "./automation-analytics-client";

export const metadata = { title: "Automation Analytics" };
export const dynamic = "force-dynamic";

export default async function AutomationAnalyticsPage() {
  const auth = await getCurrentProfile();
  if (!auth) redirect("/login");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Automation Analytics"
        description="Daily, hourly, and per-action rollups from automation runs — with CSV/XLSX export for external use."
      />
      <AutomationAnalyticsClient />
    </div>
  );
}
