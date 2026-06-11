import type { User } from "@supabase/supabase-js";
import type { Role } from "@fabble/shared";

import { createClient } from "@/lib/supabase/server";

export interface Profile {
  id: string;
  full_name: string | null;
  role: Role;
  is_active: boolean;
}

export interface CurrentProfile {
  user: User;
  profile: Profile;
}

/**
 * Returns the authenticated user together with their `profiles` row, or
 * `null` when there is no session, no profile, or the profile has been
 * deactivated (deactivated users are signed out immediately).
 *
 * Server-side only (Server Components, Server Actions, Route Handlers).
 */
export async function getCurrentProfile(): Promise<CurrentProfile | null> {
  const supabase = createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, full_name, role, is_active")
    .eq("id", user.id)
    .maybeSingle<Profile>();

  if (!profile || !profile.is_active) {
    // Deactivated (or orphaned) account — treat as logged out.
    await supabase.auth.signOut();
    return null;
  }

  return { user, profile };
}
