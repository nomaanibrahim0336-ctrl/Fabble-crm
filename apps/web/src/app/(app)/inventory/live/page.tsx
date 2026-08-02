import { Boxes } from "lucide-react";
import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { getCurrentProfile } from "@/lib/auth";

import { LiveInventoryClient } from "./live-inventory-client";

export const metadata = { title: "Live Inventory" };
export const dynamic = "force-dynamic";

/**
 * Live Inventory: 3-pool stock tracking (Warehouse / In-Transit / Return).
 * A flat SKU-level grid with quick actions, distinct from the Product →
 * Color → Size tree at /inventory, which still tracks Available/Committed
 * for the pre-existing order-confirm reservation flow.
 */
export default async function LiveInventoryPage() {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live Inventory"
        description="Warehouse, In-Transit and Return stock for every SKU, with a full movement history."
        icon={Boxes}
        accent="teal"
        actions={
          <Button asChild variant="outline">
            <a href="/inventory">Inventory tree</a>
          </Button>
        }
      />
      <LiveInventoryClient canAdjust={can(auth.profile.role, "inventory.adjust")} />
    </div>
  );
}
