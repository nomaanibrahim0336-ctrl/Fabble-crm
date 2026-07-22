import { can } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

import { CannedResponsesTable, type CannedResponseRow } from "./canned-responses-table";

export const metadata = { title: "Canned responses" };
export const dynamic = "force-dynamic";

/**
 * Canned response library manager (spec 6.5) — the shared Roman
 * Urdu/English reply library used by the inbox composer's "Insert canned
 * response" picker (apps/web/src/app/(app)/inbox/thread-view.tsx). Backed
 * by GET/POST /api/canned-responses and DELETE /api/canned-responses/[id].
 */
export default async function CannedResponsesPage() {
  const auth = await getCurrentProfile();
  // (app)/layout.tsx already redirected anonymous visitors.
  if (!auth) return null;

  const canEdit = can(auth.profile.role, "inbox.send");

  const supabase = createClient();
  const { data: cannedResponses, error } = await supabase
    .from("canned_responses")
    .select("id, title, body, language, created_at")
    .order("title", { ascending: true })
    .returns<CannedResponseRow[]>();

  if (error) {
    throw new Error(`Failed to load canned responses: ${error.message}`);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Canned responses"
        description="Reusable reply snippets agents can insert into inbox messages without retyping them."
      />
      {!canEdit && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Read-only</CardTitle>
            <CardDescription>
              Only owners, managers and agents can add or remove canned responses.
            </CardDescription>
          </CardHeader>
        </Card>
      )}
      <CannedResponsesTable cannedResponses={cannedResponses ?? []} canEdit={canEdit} />
    </div>
  );
}
