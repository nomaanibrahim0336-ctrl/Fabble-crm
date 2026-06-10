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
      <Button variant="outline" asChild>
        <Link href="/settings/integrations">Integrations</Link>
      </Button>
    </div>
  );
}
