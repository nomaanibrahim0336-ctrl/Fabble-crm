export const EXPENSE_CATEGORIES = [
  "operational",
  "courier",
  "ads",
  "packaging",
  "salaries",
  "rent",
  "utilities",
  "other",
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
  other: "Other",
};

export interface Expense {
  id: string;
  category: ExpenseCategory;
  amount: number;
  description: string;
  expense_date: string;
  reference: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProfitLossSummary {
  period: { from: string; to: string };
  revenue: number;
  cogs: number;
  gross_profit: number;
  expenses: { category: ExpenseCategory; total: number }[];
  total_expenses: number;
  net_profit: number;
  order_count: number;
}
