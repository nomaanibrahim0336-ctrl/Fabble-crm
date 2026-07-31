import { can } from "@fabble/shared";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";

import { AccountingClient } from "./accounting-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Accounting" };

export default async function AccountingPage() {
  const auth = await getCurrentProfile();
  if (!auth) redirect("/login");

  const canEdit = can(auth.profile.role, "accounting.edit");

  return (
    <div className="space-y-8 p-6">
      <PageHeader
        title="Accounting"
        description="Profit & Loss on delivered sales (when payment is received), plus expenses, marketing spend, and failed delivery costs."
      />
      <AccountingClient canEdit={canEdit} />
    </div>
  );
}
