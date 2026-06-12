import Link from "next/link";
import { can, ORDER_CHANNELS, ORDER_STATUSES, type OrderChannel, type OrderStatus } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { OrdersTable, type OrderRow } from "./orders-table";

export const metadata = { title: "Orders" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

interface OrdersPageProps {
  searchParams?: {
    status?: string;
    channel?: string;
    q?: string;
    page?: string;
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

  const auth = await getCurrentProfile();
  const canCreate = !!auth && can(auth.profile.role, "orders.write");

  const supabase = createClient();
  let query = supabase
    .from("orders")
    .select(
      "id, order_number, status, channel, payment_method, payment_status, total, shipping_name, shipping_phone, shipping_city, created_at",
      { count: "exact" },
    )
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
      <PageHeader
        title="Orders"
        description="Manage and confirm incoming orders."
        actions={
          canCreate ? (
            <Button asChild>
              <Link href="/orders/new">New order</Link>
            </Button>
          ) : undefined
        }
      />
      <OrdersTable
        orders={(data ?? []) as OrderRow[]}
        total={count ?? 0}
        page={page}
        pageSize={PAGE_SIZE}
        filters={{ status, channel, q: q ?? "" }}
      />
    </div>
  );
}
