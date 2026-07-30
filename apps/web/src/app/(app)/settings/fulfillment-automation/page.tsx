import { redirect } from "next/navigation";
import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";

import { FulfillmentAutomationForm } from "./fulfillment-automation-form";

export const metadata = { title: "Order Fulfillment Automation" };
export const dynamic = "force-dynamic";

/** Settings → Order Fulfillment Automation (owner/manager): the master switch, per-stage toggles, and template wiring for the WhatsApp-button-gated order workflow. */
export default async function FulfillmentAutomationSettingsPage() {
  const auth = await getCurrentProfile();
  if (!auth) redirect("/login");
  if (!can(auth.profile.role, "automations.edit")) redirect("/settings");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Order Fulfillment Automation"
        description="Verification, packing authorization, courier booking, dispatch and delivery tracking — driven by WhatsApp button replies. Run it fully automatic, or turn any stage off and handle it manually."
      />
      <FulfillmentAutomationForm />
    </div>
  );
}
