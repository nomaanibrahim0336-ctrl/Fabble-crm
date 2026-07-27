/** Shared display formatters for client components (order/shipment/inventory tables). */

import { formatPhoneLocalPK } from "@fabble/shared";

/** Pakistani mobile for display (`03…`), or fallback for legacy/foreign values. */
export function formatPhone(value: string | null | undefined): string {
  if (value == null || value.trim() === "") return "—";
  return formatPhoneLocalPK(value) ?? value.trim();
}

/** `Rs 1,234` — accepts a number, a numeric string (as returned by some numeric DB columns), or null/undefined. */
export function formatCurrency(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const num = typeof value === "string" ? Number(value) : value;
  return Number.isNaN(num) ? "—" : `Rs ${num.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

/**
 * Formats an ISO timestamp for display. `style: "date"` (default) renders
 * just the date; `"datetime"` also includes the time.
 */
export function formatDate(value: string | null | undefined, style: "date" | "datetime" = "date"): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return style === "datetime" ? date.toLocaleString() : date.toLocaleDateString();
}
