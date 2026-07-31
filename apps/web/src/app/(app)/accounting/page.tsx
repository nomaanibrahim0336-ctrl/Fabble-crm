import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";
import { redirect } from "next/navigation";

import { PlSummary } from "./pl-summary";
import { ExpensesTable } from "./expenses-table";

export const dynamic = "force-dynamic";
export const metadata = { title: "Accounting" };

export default async function AccountingPage() {
  const auth = await getCurrentProfile();
  if (!auth) redirect("/login");

  const canEdit = can(auth.profile.role, "accounting.edit");

  return (
    <div className="space-y-6 p-6">
      <PageHeader
        title="Accounting"
        description="Track operational expenses and view your P&L by period."
      />
      <PlSummary />
      <ExpensesTable canEdit={canEdit} />
    </div>
  );
}
