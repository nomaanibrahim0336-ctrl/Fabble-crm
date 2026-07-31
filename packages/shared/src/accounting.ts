export const EXPENSE_CATEGORIES = [
  "operational", "courier", "ads", "packaging", "salaries",
  "rent", "utilities", "software", "tax", "sampling", "other",
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  operational: "Operational",
  courier: "Courier",
  ads: "Ads & Marketing",
  packaging: "Packaging",
  salaries: "Salaries",
  rent: "Rent",
  utilities: "Utilities",
  software: "Software",
  tax: "Tax Expense",
  sampling: "Sampling",
  other: "Other",
};

export interface Expense {
  id: string;
  category: ExpenseCategory;
  amount: number;
  description: string;
  expense_date: string;
  reference: string | null;
  product_id: string | null;
  product_name: string | null;
  sample_quantity: number | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export const MARKETING_CHANNELS = ["meta", "google", "tiktok", "other"] as const;
export type MarketingChannel = (typeof MARKETING_CHANNELS)[number];

export const MARKETING_CHANNEL_LABELS: Record<MarketingChannel, string> = {
  meta: "Meta (Facebook/Instagram)",
  google: "Google",
  tiktok: "TikTok",
  other: "Other",
};

export interface MarketingSpend {
  id: string;
  spend_date: string;
  channel: MarketingChannel;
  amount: number;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface FailedDeliveryCost {
  id: string;
  order_id: string;
  reverse_shipping_cost: number;
  restocking_fee: number;
  total_failed_loss: number;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProfitLossSummary {
  period: { from: string; to: string };
  // Step 1 — Revenue (recognized on delivery date, not order placement)
  gross_sales: number;
  total_discounts: number;
  total_refunds: number;
  net_revenue: number;
  // Step 2 — COGS
  cogs: number;
  // Step 3 — Gross Profit
  gross_profit: number;
  // Step 4 — Operating Expenses
  marketing_by_channel: { channel: MarketingChannel; total: number }[];
  total_marketing: number;
  outbound_logistics: number;
  pps_fees: number;
  failed_delivery: number;
  commissions: number;
  fixed_overheads: { category: ExpenseCategory; total: number }[];
  total_fixed_overheads: number;
  total_operating_expenses: number;
  // Step 5 — Operating Profit
  operating_profit: number;
  // Step 6 — Tax & Net Profit
  tax_expense: number;
  net_profit: number;
  // Metrics
  order_count: number;
  gross_margin_pct: number;
  net_margin_pct: number;
  average_order_value: number;
}
