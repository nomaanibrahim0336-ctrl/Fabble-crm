/**
 * Customer CRM constants (spec 4.3 / 6.3).
 *
 * Mirrors the `cod_risk_score` check constraint on `public.customers` in
 * `supabase/migrations/20250101000300_customers.sql`.
 */

export const COD_RISK_SCORES = ["low", "medium", "high", "blocked"] as const;

export type CodRiskScore = (typeof COD_RISK_SCORES)[number];

export const COD_RISK_SCORE_LABELS: Record<CodRiskScore, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  blocked: "Blocked",
};
