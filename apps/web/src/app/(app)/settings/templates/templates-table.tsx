"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FileText } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ThunderLoader } from "@/components/ui/thunder-loader";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export interface WaTemplateRow {
  id: string;
  name: string;
  language: string | null;
  category: string | null;
  body: string | null;
  variables: string[] | null;
  meta_template_id: string | null;
  status: string | null;
  updated_at: string;
}

interface TemplatesTableProps {
  templates: WaTemplateRow[];
  canEdit: boolean;
}

function statusVariant(status: string | null): "default" | "secondary" | "destructive" | "outline" {
  if (status === "APPROVED") return "default";
  if (status === "REJECTED") return "destructive";
  return "secondary";
}

export function TemplatesTable({ templates, canEdit }: TemplatesTableProps) {
  const router = useRouter();
  const [syncing, setSyncing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function handleSync() {
    setSyncing(true);
    setError(null);
    try {
      const res = await fetch("/api/wa-templates/sync", { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        const message = json?.error?.message ?? "Failed to sync templates.";
        setError(message);
        toast.error(message);
        return;
      }
      toast.success("Templates synced from WhatsApp.");
      router.refresh();
    } catch {
      setError("Failed to sync templates.");
      toast.error("Failed to sync templates.");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="space-y-3">
      {canEdit && (
        <div className="flex items-center gap-3">
          <Button onClick={handleSync} disabled={syncing}>
            {syncing ? <ThunderLoader className="mr-2 h-4 w-4" /> : null}
            {syncing ? "Syncing…" : "Sync from WhatsApp"}
          </Button>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Language</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Body</TableHead>
              <TableHead>Variables</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {templates.length === 0 && (
              <TableRow>
                <TableCell colSpan={6}>
                  <EmptyState icon={FileText} title="No templates synced yet" description="Sync from WhatsApp to pull in your approved message templates." />
                </TableCell>
              </TableRow>
            )}
            {templates.map((template) => (
              <TableRow key={template.id}>
                <TableCell className="font-medium">{template.name}</TableCell>
                <TableCell>{template.language ?? "—"}</TableCell>
                <TableCell>{template.category ?? "—"}</TableCell>
                <TableCell className="max-w-xs truncate text-sm text-muted-foreground">
                  {template.body ?? "—"}
                </TableCell>
                <TableCell>{template.variables?.length ?? 0}</TableCell>
                <TableCell>
                  <Badge variant={statusVariant(template.status)}>{template.status ?? "UNKNOWN"}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
