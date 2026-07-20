import { Truck } from "lucide-react";
import { can, COURIERS, SHIPMENT_STATUSES, type Courier, type ShipmentStatus } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import type { AdviceItem } from "@/app/api/courier/advice/route";
import { getCurrentProfile } from "@/lib/auth";
import { getConnectedLeopardsClient } from "@/lib/couriers/leopards";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

import { buildCourierPerformance, type CourierShipmentRow } from "./courier-data";
import { AdviceTable } from "./advice-table";
import { CourierPerformanceTable } from "./courier-performance-table";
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
    from?: string;
    to?: string;
  };
}

function parseDateParam(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : value;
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

  const tab =
    searchParams.tab === "exceptions" ||
    searchParams.tab === "cod" ||
    searchParams.tab === "performance" ||
    searchParams.tab === "action-required" ||
    searchParams.tab === "billing" ||
    searchParams.tab === "rate-calculator" ||
    searchParams.tab === "loadsheets"
      ? searchParams.tab
      : "all";
  const status = SHIPMENT_STATUSES.includes(searchParams.status as ShipmentStatus)
    ? (searchParams.status as ShipmentStatus)
    : undefined;
  const courier = COURIERS.includes(searchParams.courier as Courier) ? (searchParams.courier as Courier) : undefined;
  const page = Math.max(1, Number(searchParams.page ?? "1") || 1);
  const dateFrom = parseDateParam(searchParams.from);
  const dateTo = parseDateParam(searchParams.to);

  const supabase = createClient();

  if (tab === "action-required") {
    const adviceItems: AdviceItem[] = [];
    let adviceError: string | null = null;
    const [leopards, postex] = await Promise.all([
      getConnectedLeopardsClient(supabase),
      getConnectedPostExClient(supabase),
    ]);
    if (!leopards && !postex) {
      adviceError = "Neither Leopards nor PostEx is connected. Connect one in Settings → Integrations.";
    } else {
      try {
        if (leopards) {
          const leopardsItems = await leopards.getAdviceList();
          adviceItems.push(
            ...leopardsItems.map((item) => ({
              id: String(item.id),
              courier: "leopards" as const,
              cnNumber: item.cnNumber,
              status: item.status,
              reason: item.reason || item.status,
              consigneeName: item.consigneeName,
              consigneeMobile: item.consigneeMobile,
            })),
          );
        }
        if (postex) {
          // PostEx has no "list of held packets" endpoint (see
          // /api/courier/advice's GET handler) — synthesize the queue from
          // our own already-observed failed-attempt PostEx shipments.
          const { data: postexShipments } = await supabase
            .from("shipments")
            .select("id, cn_number, status_raw, orders(shipping_name, shipping_phone)")
            .eq("courier", "postex")
            .eq("status", "failed_attempt")
            .not("cn_number", "is", null);
          for (const shipment of postexShipments ?? []) {
            const order = Array.isArray(shipment.orders) ? shipment.orders[0] : shipment.orders;
            adviceItems.push({
              id: shipment.id,
              courier: "postex",
              cnNumber: shipment.cn_number as string,
              status: "failed_attempt",
              reason: shipment.status_raw || "Delivery attempt failed",
              consigneeName: order?.shipping_name ?? "",
              consigneeMobile: order?.shipping_phone ?? "",
            });
          }
        }
      } catch (err) {
        adviceError = err instanceof Error ? err.message : "Failed to load the advice list.";
      }
    }

    return (
      <div className="space-y-6">
        <PageHeader title="Courier" description="Bookings, tracking and delivery performance." icon={Truck} accent="teal" />
        <CourierTable
          shipments={[]}
          total={0}
          page={1}
          pageSize={PAGE_SIZE}
          filters={{ status: "", courier: "" }}
          tab={tab}
          canSettle={can(auth.profile.role, "cod.settle")}
          canWrite={can(auth.profile.role, "orders.write")}
          canDelete={can(auth.profile.role, "orders.delete")}
          actionRequired={
            adviceError ? (
              <p className="text-sm text-destructive">{adviceError}</p>
            ) : (
              <AdviceTable items={adviceItems} />
            )
          }
        />
      </div>
    );
  }

  if (tab === "billing" || tab === "rate-calculator" || tab === "loadsheets") {
    return (
      <div className="space-y-6">
        <PageHeader title="Courier" description="Bookings, tracking and delivery performance." icon={Truck} accent="teal" />
        <CourierTable
          shipments={[]}
          total={0}
          page={1}
          pageSize={PAGE_SIZE}
          filters={{ status: "", courier: "" }}
          tab={tab}
          canSettle={can(auth.profile.role, "cod.settle")}
          canWrite={can(auth.profile.role, "orders.write")}
          canDelete={can(auth.profile.role, "orders.delete")}
        />
      </div>
    );
  }

  if (tab === "performance") {
    const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
    const { data: shipments } = await supabase
      .from("shipments")
      .select("courier, status, created_at, delivered_at, orders(shipping_city)")
      .gte("created_at", cutoff)
      .returns<{ courier: Courier; status: ShipmentStatus | null; created_at: string; delivered_at: string | null; orders: { shipping_city: string | null } | { shipping_city: string | null }[] | null }[]>();

    const performanceRows = buildCourierPerformance(
      (shipments ?? []).map((row) => ({
        courier: row.courier,
        status: row.status,
        created_at: row.created_at,
        delivered_at: row.delivered_at,
        shipping_city: Array.isArray(row.orders) ? row.orders[0]?.shipping_city ?? null : row.orders?.shipping_city ?? null,
      })) satisfies CourierShipmentRow[],
    );

    return (
      <div className="space-y-6">
        <PageHeader title="Courier" description="Bookings, tracking and delivery performance." icon={Truck} accent="teal" />
        <CourierTable
          shipments={[]}
          total={0}
          page={1}
          pageSize={PAGE_SIZE}
          filters={{ status: "", courier: "" }}
          tab={tab}
          canSettle={can(auth.profile.role, "cod.settle")}
          canWrite={can(auth.profile.role, "orders.write")}
          canDelete={can(auth.profile.role, "orders.delete")}
          performance={<CourierPerformanceTable rows={performanceRows} />}
        />
      </div>
    );
  }

  let query = supabase
    .from("shipments")
    .select(
      "id, order_id, courier, cn_number, label_url, cod_amount, weight_grams, status, status_raw, delivered_at, returned_at, cod_settled, cod_settled_at, last_polled_at, created_at, customer_address, customer_phone, customer_city, shipper_name, shipper_phone, shipper_address, shipper_city, orders(order_number, shipping_name, shipping_city)",
      { count: "exact" },
    )
    .order("created_at", { ascending: false });

  if (tab === "all") {
    if (status) query = query.eq("status", status);
    if (courier) query = query.eq("courier", courier);
    if (dateFrom) query = query.gte("created_at", dateFrom);
    if (dateTo) query = query.lte("created_at", `${dateTo}T23:59:59.999`);
  } else if (tab === "exceptions") {
    const cutoff = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    query = query.or(
      `status.eq.failed_attempt,status.eq.return_initiated,and(status.in.(booked,picked,in_transit,out_for_delivery),created_at.lt.${cutoff})`,
    );
  } else if (tab === "cod") {
    query = query.eq("status", "delivered").eq("cod_settled", false);
  }

  const pageFrom = (page - 1) * PAGE_SIZE;
  const pageTo = pageFrom + PAGE_SIZE - 1;
  const { data, count } = await query.range(pageFrom, pageTo);

  return (
    <div className="space-y-6">
      <PageHeader title="Courier" description="Bookings, tracking and delivery performance." icon={Truck} accent="teal" />
      <CourierTable
        shipments={(data ?? []) as unknown as ShipmentRow[]}
        total={count ?? 0}
        page={page}
        pageSize={PAGE_SIZE}
        filters={{ status: status ?? "", courier: courier ?? "", from: dateFrom ?? "", to: dateTo ?? "" }}
        tab={tab}
        canSettle={can(auth.profile.role, "cod.settle")}
        canWrite={can(auth.profile.role, "orders.write")}
        canDelete={can(auth.profile.role, "orders.delete")}
      />
    </div>
  );
}
