"use client";

import { useCallback, useState } from "react";

import { ExpensesTable } from "./expenses-table";
import { FailedDeliveryTable } from "./failed-delivery-table";
import { MarketingSpendTable } from "./marketing-spend-table";
import { PlSummary } from "./pl-summary";

export function AccountingClient({ canEdit }: { canEdit: boolean }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const onMutated = useCallback(() => setRefreshKey((k) => k + 1), []);

  return (
    <div className="space-y-8">
      <PlSummary refreshKey={refreshKey} />
      <ExpensesTable canEdit={canEdit} onMutated={onMutated} />
      <MarketingSpendTable canEdit={canEdit} onMutated={onMutated} />
      <FailedDeliveryTable canEdit={canEdit} onMutated={onMutated} />
    </div>
  );
}
