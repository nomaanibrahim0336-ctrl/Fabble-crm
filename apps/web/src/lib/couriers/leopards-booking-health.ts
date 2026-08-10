import type { SupabaseClient } from "@supabase/supabase-js";

const DORMANT_RE = /dormant|blocked and cannot make bookings/i;

/** True when a Leopards / courier error indicates the merchant account cannot book. */
export function isLeopardsDormantBookingError(message: string): boolean {
  return DORMANT_RE.test(message);
}

/**
 * Persists a booking failure onto `integrations.last_error` so Settings →
 * Integrations shows why Leopards is connected but unusable for bookings.
 * Best-effort — never throws into the book path.
 */
export async function recordLeopardsBookingFailure(
  supabase: SupabaseClient,
  message: string,
): Promise<void> {
  if (!isLeopardsDormantBookingError(message) && !/leopards/i.test(message)) {
    return;
  }
  const lastError = isLeopardsDormantBookingError(message)
    ? "Leopards account is dormant — bookings are blocked by Leopards. Contact Leopards support to reactivate, or book with PostEx."
    : message.slice(0, 1000);
  try {
    await supabase
      .from("integrations")
      .update({ last_error: lastError, updated_at: new Date().toISOString() })
      .eq("provider", "leopards")
      .eq("status", "connected");
  } catch {
    // ignore
  }
}

/** Clears a prior dormant/booking error after a successful Leopards book. */
export async function clearLeopardsBookingError(supabase: SupabaseClient): Promise<void> {
  try {
    await supabase
      .from("integrations")
      .update({ last_error: null, updated_at: new Date().toISOString() })
      .eq("provider", "leopards")
      .eq("status", "connected")
      .not("last_error", "is", null);
  } catch {
    // ignore
  }
}
