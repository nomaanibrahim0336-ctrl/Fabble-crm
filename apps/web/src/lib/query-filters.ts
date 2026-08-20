/**
 * Shared status/channel/search filter builders for orders and customers,
 * applied identically across the list route, the export route, and the
 * server-rendered list/kanban pages for each — previously copy-pasted at
 * each call site.
 */

/**
 * Strips characters that would otherwise be interpreted as ILIKE
 * wildcards/separators, or as PostgREST `or=(...)` filter-list grammar, in a
 * raw search term embedded in a `.or()` string.
 *
 * `%` is the ILIKE wildcard. `,` separates conditions inside `or=(...)`.
 * `(` and `)` delimit the group itself — previously not stripped here, so
 * e.g. a search term ending in `)` closed the group early and the remainder
 * of the term was parsed as filter syntax, returning a PostgREST grammar
 * error (400) instead of a search result. Not a predicate-injection path
 * (no way to smuggle a *new* column/operator without `,`), but still wrong
 * for a function named "escape". Stripped rather than backslash-escaped
 * because PostgREST's `or` filter list has no escape character for `()`.
 */
export function escapeIlike(q: string): string {
  return q.replace(/[%,()]/g, "");
}

/** Minimal structural shape of the Supabase-js fluent query builder methods these filters need. */
interface FilterableQuery<Q> {
  eq(column: string, value: unknown): Q;
  gte(column: string, value: unknown): Q;
  or(filters: string): Q;
  is(column: string, value: null): Q;
}

export interface OrderListFilters {
  status?: string | null;
  channel?: string | null;
  q?: string | null;
}

/**
 * Applies the orders list's `status`/`channel`/`q` filters (spec 6.2 / 8) to
 * a Supabase query builder, plus the `deleted_at IS NULL` exclusion every
 * order list/export/table view needs.
 *
 * This used to be left to each call site: GET /api/orders and the export
 * route both added it manually, but the server-rendered (app)/orders/page.tsx
 * table/kanban queries didn't — a deleted order stayed visible there forever,
 * and re-deleting it from the still-stale list failed with "already
 * deleted". Centralizing it here means a caller can't forget it.
 */
export function applyOrderFilters<Q extends FilterableQuery<Q>>(query: Q, filters: OrderListFilters): Q {
  let result = query.is("deleted_at", null);
  if (filters.status) result = result.eq("status", filters.status);
  if (filters.channel) result = result.eq("channel", filters.channel);
  if (filters.q) {
    const escaped = escapeIlike(filters.q);
    result = result.or(
      `order_number.ilike.%${escaped}%,shipping_name.ilike.%${escaped}%,shipping_phone.ilike.%${escaped}%`,
    );
  }
  return result;
}

export interface CustomerListFilters {
  risk?: string | null;
  segment?: string | null;
  q?: string | null;
}

/** Applies the customers list's `risk`/`segment`/`q` filters (spec 6.3 / 8) to a Supabase query builder. */
export function applyCustomerFilters<Q extends FilterableQuery<Q>>(query: Q, filters: CustomerListFilters): Q {
  let result = query;
  if (filters.risk) result = result.eq("cod_risk_score", filters.risk);
  if (filters.segment === "repeat") result = result.gte("total_orders", 2);
  if (filters.q) {
    const escaped = escapeIlike(filters.q);
    result = result.or(`full_name.ilike.%${escaped}%,phone.ilike.%${escaped}%,city.ilike.%${escaped}%`);
  }
  return result;
}
