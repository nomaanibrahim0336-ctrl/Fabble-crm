import { redirect } from "next/navigation";
import { ShoppingCart } from "lucide-react";
import { can, PURGE_DELETED_ORDERS_RETENTION_DAYS } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { DeletedOrdersTable, type DeletedOrderRow } from "./deleted-orders-table";

export const metadata = { title: "Deleted orders" };
export const dynamic = "force-dynamic";

const DELETED_ORDER_COLUMNS =
  "id, order_number, status, channel, payment_method, payment_status, total, shipping_name, shipping_phone, shipping_city, created_at, deleted_at";

/**
 * Trash view for orders (spec follow-up): deleted orders keep showing here
 * until the daily purge job removes them
 * ({@link PURGE_DELETED_ORDERS_RETENTION_DAYS} days after deletion). Restore
 * undoes the deletion; Delete permanently skips the wait.
 */
export default async function DeletedOrdersPage() {
  const auth = await getCurrentProfile();
  if (!auth) redirect("/login");
  if (!can(auth.profile.role, "orders.delete")) redirect("/orders");

  const supabase = createClient();
  const { data } = await supabase
    .from("orders")
    .select(DELETED_ORDER_COLUMNS)
    .not("deleted_at", "is", null)
    .order("deleted_at", { ascending: false });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Deleted orders"
        description={`Orders deleted from the main list. Anything sitting here longer than ${PURGE_DELETED_ORDERS_RETENTION_DAYS} days is removed automatically and can't be recovered.`}
        icon={ShoppingCart}
        accent="blue"
      />
      <DeletedOrdersTable
        orders={(data ?? []) as DeletedOrderRow[]}
        retentionDays={PURGE_DELETED_ORDERS_RETENTION_DAYS}
      />
    </div>
  );
}
