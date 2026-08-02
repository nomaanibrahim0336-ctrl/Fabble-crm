import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";

import { ProductDetailClient } from "./product-detail-client";

export const metadata = { title: "Product detail — Live Inventory" };
export const dynamic = "force-dynamic";

export default async function LiveInventoryProductPage({ params }: { params: { variantId: string } }) {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  return (
    <div className="space-y-6">
      <PageHeader title="Product detail" description="Current stock and full movement history for this SKU." accent="teal" />
      <ProductDetailClient variantId={params.variantId} />
    </div>
  );
}
