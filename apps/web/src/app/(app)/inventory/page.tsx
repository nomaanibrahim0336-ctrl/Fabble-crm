import { PageHeader } from "@/components/layout/page-header";

export const metadata = { title: "Inventory" };

export default function InventoryPage() {
  return (
    <PageHeader
      title="Inventory"
      description="Stock levels and low-stock alerts."
    />
  );
}
