import Link from "next/link";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Workspace configuration and preferences."
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" asChild>
          <Link href="/settings/branding">Branding</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/settings/integrations">Integrations</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/settings/team">Team</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/settings/templates">Templates</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/settings/canned-responses">Canned responses</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/settings/system-health">System Health</Link>
        </Button>
      </div>
    </div>
  );
}
