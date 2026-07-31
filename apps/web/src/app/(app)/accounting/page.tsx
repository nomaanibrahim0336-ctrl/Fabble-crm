import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";
import { redirect } from "next/navigation";

import { PlSummary } from "./pl-summary";
import { ExpensesTable } from "./expenses-table";
import { MarketingSpendTable } from "./marketing-spend-table";
import { FailedDeliveryTable } from "./failed-delivery-table";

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
        description="Profit & Loss statement, expenses, marketing spend, and failed delivery costs."
      />
      <PlSummary />
      <ExpensesTable canEdit={canEdit} />
      <MarketingSpendTable canEdit={canEdit} />
      <FailedDeliveryTable canEdit={canEdit} />
    </div>
  );
}
