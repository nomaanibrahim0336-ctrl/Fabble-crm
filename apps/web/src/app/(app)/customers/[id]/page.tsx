import { notFound } from "next/navigation";
import Link from "next/link";
import { ShoppingCart } from "lucide-react";
import {
  can,
  ORDER_CHANNEL_LABELS,
  ORDER_STATUS_LABELS,
  type CodRiskScore,
  type OrderChannel,
  type OrderStatus,
} from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { CustomerProfile } from "./customer-profile";
import { RISK_BADGE_CLASS } from "../customers-table";

export const metadata = { title: "Customer" };
export const dynamic = "force-dynamic";

function formatCurrency(value: number | null): string {
  if (value === null) return "—";
  return `Rs ${value.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export default async function CustomerDetailPage({ params }: { params: { id: string } }) {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  const supabase = createClient();
  const { data: customer } = await supabase
    .from("customers")
    .select("*")
    .eq("id", params.id)
    .maybeSingle();

  if (!customer) notFound();

  const { data: orders } = await supabase
    .from("orders")
    .select("id, order_number, status, channel, total, created_at")
    .eq("customer_id", customer.id)
    .order("created_at", { ascending: false });

  const canWrite = can(auth.profile.role, "customers.write");
  const aov = customer.total_orders > 0 ? customer.total_spent / customer.total_orders : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title={customer.full_name ?? "Unnamed customer"}
        description={customer.phone ?? undefined}
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Lifetime value</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
              <div>
                <p className="text-muted-foreground">Orders</p>
                <p className="text-lg font-semibold">{customer.total_orders}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Total spent</p>
                <p className="text-lg font-semibold">{formatCurrency(customer.total_spent)}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Avg. order value</p>
                <p className="text-lg font-semibold">{formatCurrency(aov)}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Returns</p>
                <p className="text-lg font-semibold">{customer.total_returned}</p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Orders</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Order</TableHead>
                      <TableHead>Channel</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead>Placed</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(orders ?? []).length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5}>
                          <EmptyState icon={ShoppingCart} title="No orders yet" description="Orders placed by this customer will show up here." />
                        </TableCell>
                      </TableRow>
                    ) : (
                      (orders ?? []).map((order) => (
                        <TableRow key={order.id}>
                          <TableCell className="font-medium">
                            <Link href={`/orders/${order.id}`} className="hover:underline">
                              {order.order_number ?? order.id.slice(0, 8)}
                            </Link>
                          </TableCell>
                          <TableCell>
                            {order.channel ? ORDER_CHANNEL_LABELS[order.channel as OrderChannel] : "—"}
                          </TableCell>
                          <TableCell>
                            <Badge>{ORDER_STATUS_LABELS[order.status as OrderStatus]}</Badge>
                          </TableCell>
                          <TableCell className="text-right">{formatCurrency(order.total)}</TableCell>
                          <TableCell className="text-sm text-muted-foreground">
                            {formatDate(order.created_at)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-lg">Profile</CardTitle>
              <Badge className={RISK_BADGE_CLASS[(customer.cod_risk_score as CodRiskScore | null) ?? "low"]}>
                {customer.cod_risk_score ?? "low"}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div>
                <p className="text-muted-foreground">City</p>
                <p className="font-medium">{customer.city ?? "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Email</p>
                <p className="font-medium">{customer.email ?? "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Address</p>
                <p className="font-medium">{customer.address ?? "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Source</p>
                <p className="font-medium capitalize">{customer.source ?? "—"}</p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Notes & tags</CardTitle>
            </CardHeader>
            <CardContent>
              <CustomerProfile
                customerId={customer.id}
                notes={customer.notes}
                tags={customer.tags ?? []}
                codRiskScore={customer.cod_risk_score as CodRiskScore | null}
                readOnly={!canWrite}
              />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
