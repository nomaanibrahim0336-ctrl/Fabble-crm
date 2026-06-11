import { PageHeader } from "@/components/layout/page-header";

export const metadata = { title: "Orders" };

export default function OrdersPage() {
  return (
    <PageHeader
      title="Orders"
      description="Manage and confirm incoming orders."
    />
  );
}
