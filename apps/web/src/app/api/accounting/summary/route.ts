import { NextResponse } from "next/server";
import { type ExpenseCategory, type ProfitLossSummary } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const RELATION_DOES_NOT_EXIST = "42P01";

/**
 * GET /api/accounting/summary?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * P&L for the date range:
 *   revenue  = accounting_revenue() — COD collected on delivered orders
 *   cogs     = accounting_cogs()    — unit cost × qty for delivered orders
 *   expenses = expenses table grouped by category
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

  const supabase = createClient();

  const [revenueResult, cogsResult, orderCountResult, expensesResult] = await Promise.all([
    supabase.rpc("accounting_revenue", { p_from: from, p_to: to }),
    supabase.rpc("accounting_cogs", { p_from: from, p_to: to }),
    supabase.rpc("accounting_order_count", { p_from: from, p_to: to }),
    supabase
      .from("expenses")
      .select("category, amount")
      .gte("expense_date", from)
      .lte("expense_date", to),
  ]);

  if (revenueResult.error) return apiError(500, "DB_ERROR", revenueResult.error.message);
  if (cogsResult.error) return apiError(500, "DB_ERROR", cogsResult.error.message);

  const expensesMissing = expensesResult.error?.code === RELATION_DOES_NOT_EXIST;
  if (expensesResult.error && !expensesMissing) {
    return apiError(500, "DB_ERROR", expensesResult.error.message);
  }

  const revenue = Number(revenueResult.data ?? 0);
  const cogs = Number(cogsResult.data ?? 0);
  const order_count = Number(orderCountResult.data ?? 0);

  const rows = expensesResult.data ?? [];
  const byCategory = new Map<ExpenseCategory, number>();
  for (const row of rows) {
    const cat = row.category as ExpenseCategory;
    byCategory.set(cat, (byCategory.get(cat) ?? 0) + Number(row.amount));
  }

  const expenses = Array.from(byCategory.entries())
    .map(([category, total]) => ({ category, total }))
    .sort((a, b) => b.total - a.total);

  const total_expenses = expenses.reduce((sum, e) => sum + e.total, 0);
  const gross_profit = revenue - cogs;
  const net_profit = gross_profit - total_expenses;

  const summary: ProfitLossSummary = {
    period: { from, to },
    revenue,
    cogs,
    gross_profit,
    expenses,
    total_expenses,
    net_profit,
    order_count,
  };

  return NextResponse.json({ summary });
}
