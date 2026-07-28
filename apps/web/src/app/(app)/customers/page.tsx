import { Users } from "lucide-react";
import { can, COD_RISK_SCORES, type CodRiskScore } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { getCurrentProfile } from "@/lib/auth";
import { applyCustomerFilters } from "@/lib/query-filters";
import { createClient } from "@/lib/supabase/server";

import { CustomersTable, type CustomerRow } from "./customers-table";

export const metadata = { title: "Customers" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

interface CustomersPageProps {
  searchParams?: {
    q?: string;
    risk?: string;
    segment?: string;
    page?: string;
  };
}

/**
 * Customers (CRM) list (spec 6.3): searchable table with risk and segment
 * filters. Filtering happens server-side via URL search params so the page
 * is shareable/bookmarkable.
 */
export default async function CustomersPage({ searchParams = {} }: CustomersPageProps) {
  const risk = COD_RISK_SCORES.includes(searchParams.risk as CodRiskScore)
    ? (searchParams.risk as CodRiskScore)
    : undefined;
  const segment = searchParams.segment === "repeat" ? "repeat" : undefined;
  const q = searchParams.q?.trim() || undefined;
  const page = Math.max(1, Number(searchParams.page ?? "1") || 1);

  const auth = await getCurrentProfile();
  const canExport = !!auth && can(auth.profile.role, "data.export");

  const supabase = createClient();
  let query = supabase
    .from("customers")
    .select(
      "id, full_name, phone, city, total_orders, total_spent, total_returned, cod_risk_score, last_order_at, tags",
      { count: "exact" },
    )
    .order("last_order_at", { ascending: false, nullsFirst: false });

  query = applyCustomerFilters(query, { risk, segment, q });

  const from = (page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;
  const { data, count } = await query.range(from, to);

  const exportParams = new URLSearchParams();
  if (risk) exportParams.set("risk", risk);
  if (segment) exportParams.set("segment", segment);
  if (q) exportParams.set("q", q);
  const exportHref = `/api/customers/export?${exportParams.toString()}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Customers"
        description="CRM — customer profiles, history and segments."
        icon={Users}
        accent="amber"
        actions={
          canExport ? (
            <Button asChild variant="outline">
              <a href={exportHref}>Export</a>
            </Button>
          ) : undefined
        }
      />
      <CustomersTable
        customers={(data ?? []) as CustomerRow[]}
        total={count ?? 0}
        page={page}
        pageSize={PAGE_SIZE}
        filters={{ risk, segment, q: q ?? "" }}
      />
    </div>
  );
}
