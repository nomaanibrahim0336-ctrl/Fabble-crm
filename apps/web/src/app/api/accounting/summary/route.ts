import { NextResponse } from "next/server";
import { type ExpenseCategory, type MarketingChannel, type ProfitLossSummary } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/accounting/summary?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Full spec-compliant P&L: 6-step sequential calculation. Revenue and COGS are
 * recognized on delivery date (when payment is received), not order placement.
 *
 * The `pl_*` functions are `security definer` so they bypass RLS and return
 * correct cross-table aggregates. That also makes them service-role only —
 * EXECUTE is revoked from public/anon/authenticated — so this route is the one
 * gate in front of the company P&L, and it uses the admin client to reach them.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const { searchParams } = new URL(request.url);
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  if (!from || !to) {
    return apiError(400, "VALIDATION_ERROR", "Query params 'from' and 'to' (ISO dates) are required.");
  }

  const supabase = createAdminClient();

  const [
    revenueResult,
    cogsResult,
    marketingResult,
    logisticsResult,
    ppsResult,
    failedResult,
    commissionsResult,
    overheadsResult,
    taxResult,
    orderCountResult,
  ] = await Promise.all([
    supabase.rpc("pl_net_revenue", { p_from: from, p_to: to }),
    supabase.rpc("pl_cogs", { p_from: from, p_to: to }),
    supabase.rpc("pl_marketing", { p_from: from, p_to: to }),
    supabase.rpc("pl_outbound_logistics", { p_from: from, p_to: to }),
    supabase.rpc("pl_pps_fees", { p_from: from, p_to: to }),
    supabase.rpc("pl_failed_delivery", { p_from: from, p_to: to }),
    supabase.rpc("pl_commissions", { p_from: from, p_to: to }),
    supabase.rpc("pl_fixed_overheads", { p_from: from, p_to: to }),
    supabase.rpc("pl_tax_expense", { p_from: from, p_to: to }),
    supabase.rpc("pl_order_count", { p_from: from, p_to: to }),
  ]);

  for (const r of [revenueResult, cogsResult, marketingResult, logisticsResult,
    ppsResult, failedResult, commissionsResult, overheadsResult, taxResult, orderCountResult]) {
    if (r.error) return apiError(500, "DB_ERROR", r.error.message);
  }

  // Revenue (Step 1)
  const rev = (revenueResult.data as { gross_sales: number; total_discounts: number; total_refunds: number; net_revenue: number }[] | null)?.[0] ?? { gross_sales: 0, total_discounts: 0, total_refunds: 0, net_revenue: 0 };
  const gross_sales = Number(rev.gross_sales);
  const total_discounts = Number(rev.total_discounts);
  const total_refunds = Number(rev.total_refunds);
  const net_revenue = Number(rev.net_revenue);

  // COGS (Step 2)
  const cogs = Number(cogsResult.data ?? 0);

  // Gross Profit (Step 3)
  const gross_profit = net_revenue - cogs;

  // Marketing (Step 4a)
  const marketing_rows = (marketingResult.data ?? []) as { channel: string; total: number }[];
  const marketing_by_channel = marketing_rows.map((r) => ({
    channel: r.channel as MarketingChannel,
    total: Number(r.total),
  }));
  const total_marketing = marketing_by_channel.reduce((s, r) => s + r.total, 0);

  // Logistics, PPS, Failed, Commissions (Steps 4b-4e)
  const outbound_logistics = Number(logisticsResult.data ?? 0);
  const pps_fees = Number(ppsResult.data ?? 0);
  const failed_delivery = Number(failedResult.data ?? 0);
  const commissions = Number(commissionsResult.data ?? 0);

  // Fixed Overheads (Step 4f)
  const overhead_rows = (overheadsResult.data ?? []) as { category: string; total: number }[];
  const fixed_overheads = overhead_rows.map((r) => ({
    category: r.category as ExpenseCategory,
    total: Number(r.total),
  }));
  const total_fixed_overheads = fixed_overheads.reduce((s, r) => s + r.total, 0);

  // Total Operating Expenses
  const total_operating_expenses =
    total_marketing + outbound_logistics + pps_fees + failed_delivery + commissions + total_fixed_overheads;

  // Operating Profit (Step 5)
  const operating_profit = gross_profit - total_operating_expenses;

  // Tax & Net Profit (Step 6)
  const tax_expense = Number(taxResult.data ?? 0);
  const net_profit = operating_profit - tax_expense;

  // Metrics
  const order_count = Number(orderCountResult.data ?? 0);
  const gross_margin_pct = net_revenue > 0 ? (gross_profit / net_revenue) * 100 : 0;
  const net_margin_pct = net_revenue > 0 ? (net_profit / net_revenue) * 100 : 0;
  const average_order_value = order_count > 0 ? net_revenue / order_count : 0;

  const summary: ProfitLossSummary = {
    period: { from, to },
    gross_sales, total_discounts, total_refunds, net_revenue,
    cogs, gross_profit,
    marketing_by_channel, total_marketing,
    outbound_logistics, pps_fees, failed_delivery, commissions,
    fixed_overheads, total_fixed_overheads,
    total_operating_expenses,
    operating_profit,
    tax_expense, net_profit,
    order_count, gross_margin_pct, net_margin_pct, average_order_value,
  };

  return NextResponse.json({ summary });
}
