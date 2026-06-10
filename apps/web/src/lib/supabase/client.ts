import { createBrowserClient } from "@supabase/ssr";

/**
 * Supabase client for use in Client Components (browser).
 *
 * Note: values must be exposed at build time. SUPABASE_URL /
 * SUPABASE_ANON_KEY are mirrored to NEXT_PUBLIC_* in next.config /
 * deployment config; we accept either here.
 */
export function createClient() {
  const url =
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? "";
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.SUPABASE_ANON_KEY ??
    "";

  return createBrowserClient(url, anonKey);
}
