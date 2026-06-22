import Link from "next/link";
import { ShoppingCart } from "lucide-react";
import { can, ORDER_CHANNELS, ORDER_STATUSES, type OrderChannel, type OrderStatus } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { OrdersKanban, type KanbanColumn } from "./orders-kanban";
import { OrdersTable, type OrderRow } from "./orders-table";
import { OrdersViewToggle } from "./orders-view-toggle";

export const metadata = { title: "Orders" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;
const KANBAN_COLUMN_SIZE = 15;

const ORDER_LIST_COLUMNS =
  "id, order_number, status, channel, payment_method, payment_status, total, shipping_name, shipping_phone, shipping_city, created_at";

interface OrdersPageProps {
  searchParams?: {
    status?: string;
    channel?: string;
    q?: string;
    page?: string;
    view?: string;
  };
}

/**
 * Orders list (spec 6.2): filterable, searchable table of every order.
 * Filtering happens server-side via URL search params so the page is
 * shareable/bookmarkable.
 */
export default async function OrdersPage({ searchParams = {} }: OrdersPageProps) {
  const status = ORDER_STATUSES.includes(searchParams.status as OrderStatus)
    ? (searchParams.status as OrderStatus)
    : undefined;
  const channel = ORDER_CHANNELS.includes(searchParams.channel as OrderChannel)
    ? (searchParams.channel as OrderChannel)
    : undefined;
  const q = searchParams.q?.trim() || undefined;
  const page = Math.max(1, Number(searchParams.page ?? "1") || 1);
  const view = searchParams.view === "kanban" ? "kanban" : "table";

  const auth = await getCurrentProfile();
  const canCreate = !!auth && can(auth.profile.role, "orders.write");

  const supabase = createClient();

  const otherParams = new URLSearchParams();
  if (channel) otherParams.set("channel", channel);
  if (q) otherParams.set("q", q);

  const tableHref = `/orders?${otherParams.toString()}`;
  const kanbanParams = new URLSearchParams(otherParams);
  kanbanParams.set("view", "kanban");
  const kanbanHref = `/orders?${kanbanParams.toString()}`;

  const exportParams = new URLSearchParams(otherParams);
  if (status) exportParams.set("status", status);
  const exportHref = `/api/orders/export?${exportParams.toString()}`;

  const viewToggle = (
    <OrdersViewToggle view={view === "kanban" ? "kanban" : "table"} tableHref={tableHref} kanbanHref={kanbanHref} />
  );

  const actions = (
    <div className="flex items-center gap-2">
      {viewToggle}
      <Button asChild variant="outline">
        <a href={exportHref}>Export</a>
      </Button>
      {canCreate && (
        <Button asChild>
          <Link href="/orders/new">New order</Link>
        </Button>
      )}
    </div>
  );

  if (view === "kanban") {
    const columns: KanbanColumn[] = await Promise.all(
      ORDER_STATUSES.map(async (columnStatus) => {
        let columnQuery = supabase
          .from("orders")
          // "estimated": exact for small result sets, planner estimate for
          // large ones — avoids the full count(*) scan at 100k+ rows (load
          // test finding F5, docs/LoadTestReport.md).
          .select(ORDER_LIST_COLUMNS, { count: "estimated" })
          .eq("status", columnStatus)
          .order("created_at", { ascending: false })
          .limit(KANBAN_COLUMN_SIZE);

        if (channel) columnQuery = columnQuery.eq("channel", channel);
        if (q) {
          const escaped = q.replace(/[%,]/g, "");
          columnQuery = columnQuery.or(
            `order_number.ilike.%${escaped}%,shipping_name.ilike.%${escaped}%,shipping_phone.ilike.%${escaped}%`,
          );
        }

        const { data, count } = await columnQuery;
        return { status: columnStatus, orders: (data ?? []) as OrderRow[], total: count ?? 0 };
      }),
    );

    return (
      <div className="space-y-6">
        <PageHeader title="Orders" description="Manage and confirm incoming orders." actions={actions} icon={ShoppingCart} accent="blue" />
        <OrdersKanban columns={columns} canManage={canCreate} />
      </div>
    );
  }

  let query = supabase
    .from("orders")
    // "estimated" count: avoids a full count(*) scan on deep pagination at
    // scale (load test finding F5, docs/LoadTestReport.md).
    .select(ORDER_LIST_COLUMNS, { count: "estimated" })
    .order("created_at", { ascending: false });

  if (status) query = query.eq("status", status);
  if (channel) query = query.eq("channel", channel);
  if (q) {
    const escaped = q.replace(/[%,]/g, "");
    query = query.or(
      `order_number.ilike.%${escaped}%,shipping_name.ilike.%${escaped}%,shipping_phone.ilike.%${escaped}%`,
    );
  }

  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;
  const { data, count } = await query.range(from, to);

  return (
    <div className="space-y-6">
      <PageHeader title="Orders" description="Manage and confirm incoming orders." actions={actions} icon={ShoppingCart} accent="blue" />
      <OrdersTable
        orders={(data ?? []) as OrderRow[]}
        total={count ?? 0}
        page={page}
        pageSize={PAGE_SIZE}
        filters={{ status, channel, q: q ?? "" }}
        canManage={canCreate}
      />
    </div>
  );
}
