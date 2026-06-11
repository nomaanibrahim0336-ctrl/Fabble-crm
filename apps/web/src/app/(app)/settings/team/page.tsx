import { can, type Role } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getCurrentProfile } from "@/lib/auth";
import { createAdminClient, createClient } from "@/lib/supabase/server";

import { TeamTable, type TeamMember } from "./team-table";

export const metadata = { title: "Team" };
export const dynamic = "force-dynamic";

interface ProfileRow {
  id: string;
  full_name: string | null;
  role: Role;
  is_active: boolean;
}

/**
 * Owner-only team management (spec section 7: `team.manage`).
 *
 * There is no email-invite flow: teammates self-signup at /signup (landing
 * as 'viewer' via the profile_on_signup trigger) and the owner assigns
 * their role here. Emails live in auth.users, not in profiles, so they are
 * fetched server-side via the service-role admin client.
 */
export default async function TeamPage() {
  const auth = await getCurrentProfile();
  // (app)/layout.tsx already redirected anonymous visitors.
  if (!auth) return null;

  if (!can(auth.profile.role, "team.manage")) {
    return (
      <div className="space-y-6">
        <PageHeader title="Team" />
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">No access</CardTitle>
            <CardDescription>
              Only the workspace owner can manage team members. Ask your owner
              if you need a role change.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const supabase = createClient();
  const { data: profiles, error } = await supabase
    .from("profiles")
    .select("id, full_name, role, is_active")
    .order("created_at", { ascending: true })
    .returns<ProfileRow[]>();

  if (error) {
    throw new Error(`Failed to load team members: ${error.message}`);
  }

  // Emails are stored in auth.users — look them up with the admin client.
  const emailById = new Map<string, string>();
  try {
    const admin = createAdminClient();
    const { data } = await admin.auth.admin.listUsers({
      page: 1,
      perPage: 1000,
    });
    for (const user of data?.users ?? []) {
      if (user.email) emailById.set(user.id, user.email);
    }
  } catch {
    // Without SUPABASE_SERVICE_ROLE_KEY emails simply render as "—".
  }

  const members: TeamMember[] = (profiles ?? []).map((p) => ({
    ...p,
    email: emailById.get(p.id) ?? null,
  }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Team"
        description="Manage member roles and access. New teammates sign up themselves and start as viewers until you assign a role."
      />
      <TeamTable members={members} currentUserId={auth.profile.id} />
    </div>
  );
}
