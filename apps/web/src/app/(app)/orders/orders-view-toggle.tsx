"use client";

import { useRouter } from "next/navigation";

import { SlidingTabs } from "@/components/ui/sliding-tabs";

const VIEW_TABS = [
  { key: "table", label: "Table" },
  { key: "kanban", label: "Kanban" },
] as const;

/** Table/Kanban switch for the Orders page, with the sliding tab indicator. */
export function OrdersViewToggle({
  view,
  tableHref,
  kanbanHref,
}: {
  view: "table" | "kanban";
  tableHref: string;
  kanbanHref: string;
}) {
  const router = useRouter();
  return (
    <SlidingTabs
      tabs={VIEW_TABS}
      active={view}
      onSelect={(key) => router.push(key === "kanban" ? kanbanHref : tableHref)}
    />
  );
}
