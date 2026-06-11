"use server";

import { revalidatePath } from "next/cache";
import { can, isRole } from "@fabble/shared";

import { getCurrentProfile, type CurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

/**
 * Server actions for /settings/team, guarded by the `team.manage`
 * capability (owner only). Updates go through the session-scoped client so
 * the `profiles_update_owner` RLS policy stays the final word (layer 1).
 */

export interface ActionResult {
  ok: boolean;
  error?: string;
}

async function requireTeamManage(): Promise<
  { ok: true; auth: CurrentProfile } | { ok: false; error: string }
> {
  const auth = await getCurrentProfile();
  if (!auth) return { ok: false, error: "Authentication required." };
  if (!can(auth.profile.role, "team.manage")) {
    return { ok: false, error: "Only the owner can manage the team." };
  }
  return { ok: true, auth };
}

export async function updateMemberRole(
  memberId: string,
  newRole: string,
): Promise<ActionResult> {
  const check = await requireTeamManage();
  if (!check.ok) return { ok: false, error: check.error };

  if (!isRole(newRole)) {
    return { ok: false, error: `Unknown role: ${newRole}` };
  }
  if (memberId === check.auth.profile.id) {
    return { ok: false, error: "You cannot change your own role." };
  }

  const supabase = createClient();
  const { error } = await supabase
    .from("profiles")
    .update({ role: newRole })
    .eq("id", memberId);

  if (error) return { ok: false, error: error.message };

  revalidatePath("/settings/team");
  return { ok: true };
}

export async function setMemberActive(
  memberId: string,
  isActive: boolean,
): Promise<ActionResult> {
  const check = await requireTeamManage();
  if (!check.ok) return { ok: false, error: check.error };

  if (memberId === check.auth.profile.id) {
    return { ok: false, error: "You cannot deactivate your own account." };
  }

  const supabase = createClient();
  const { error } = await supabase
    .from("profiles")
    .update({ is_active: isActive })
    .eq("id", memberId);

  if (error) return { ok: false, error: error.message };

  revalidatePath("/settings/team");
  return { ok: true };
}
