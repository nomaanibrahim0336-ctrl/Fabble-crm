import { can, COURIERS, SHIPMENT_STATUSES, type Courier, type ShipmentStatus } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { CourierTable, type ShipmentRow } from "./courier-table";

export const metadata = { title: "Courier" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

interface CourierPageProps {
  searchParams?: {
    status?: string;
    courier?: string;
    tab?: string;
    page?: string;
  };
}

/**
 * Courier module (spec 6.7): shipment table with All / Exceptions / COD
 * Reconciliation tabs. Exceptions surfaces failed attempts, returns in
 * progress, and shipments >5 days in transit. COD Reconciliation lists
 * delivered & unsettled shipments with a bulk mark-settled action.
 */
export default async function CourierPage({ searchParams = {} }: CourierPageProps) {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  const tab = searchParams.tab === "exceptions" || searchParams.tab === "cod" ? searchParams.tab : "all";
  const status = SHIPMENT_STATUSES.includes(searchParams.status as ShipmentStatus)
    ? (searchParams.status as ShipmentStatus)
    : undefined;
  const courier = COURIERS.includes(searchParams.courier as Courier) ? (searchParams.courier as Courier) : undefined;
  const page = Math.max(1, Number(searchParams.page ?? "1") || 1);

  const supabase = createClient();
  let query = supabase
    .from("shipments")
    .select(
      "id, order_id, courier, cn_number, label_url, cod_amount, status, status_raw, delivered_at, returned_at, cod_settled, cod_settled_at, last_polled_at, created_at, orders(order_number, shipping_name, shipping_city)",
      { count: "exact" },
    )
    .order("created_at", { ascending: false });

  if (tab === "all") {
    if (status) query = query.eq("status", status);
    if (courier) query = query.eq("courier", courier);
  } else if (tab === "exceptions") {
    const cutoff = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    query = query.or(
      `status.eq.failed_attempt,status.eq.return_initiated,and(status.in.(booked,picked,in_transit,out_for_delivery),created_at.lt.${cutoff})`,
    );
  } else if (tab === "cod") {
    query = query.eq("status", "delivered").eq("cod_settled", false);
  }

  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;
  const { data, count } = await query.range(from, to);

  return (
    <div className="space-y-6">
      <PageHeader title="Courier" description="Bookings, tracking and delivery performance." />
      <CourierTable
        shipments={(data ?? []) as unknown as ShipmentRow[]}
        total={count ?? 0}
        page={page}
        pageSize={PAGE_SIZE}
        filters={{ status: status ?? "", courier: courier ?? "" }}
        tab={tab}
        canSettle={can(auth.profile.role, "cod.settle")}
      />
    </div>
  );
}
