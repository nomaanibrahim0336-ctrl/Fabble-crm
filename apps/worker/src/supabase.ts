import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import WebSocket from "ws";

/**
 * Service-role Supabase client for the worker. RLS is bypassed (spec 9.4) —
 * every write below is system ingestion with no end-user session.
 *
 * Lazily constructed so importing this module never reads env vars or opens
 * a connection — required for `tsc` builds without a configured environment.
 */
let client: SupabaseClient | undefined;

export function getServiceClient(): SupabaseClient {
  if (!client) {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) {
      throw new Error(
        "Missing required environment variables: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY",
      );
    }
    client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      // Node's native WebSocket only ships in v22+; supply `ws` explicitly
      // so the realtime client works on our Node 20 runtime.
      realtime: { transport: WebSocket as never },
    });
  }
  return client;
}
