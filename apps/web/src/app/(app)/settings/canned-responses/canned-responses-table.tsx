"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { MessageSquareText } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

export interface CannedResponseRow {
  id: string;
  title: string;
  body: string;
  language: string;
  created_at: string;
}

interface CannedResponsesTableProps {
  cannedResponses: CannedResponseRow[];
  canEdit: boolean;
}

async function postJson(
  url: string,
  method: "POST" | "DELETE",
  body?: unknown,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok) return { ok: true };
    const errorMessage = (payload?.error as { message?: string } | undefined)?.message;
    return { ok: false, error: errorMessage ?? `Request failed (${response.status}).` };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}

export function CannedResponsesTable({ cannedResponses, canEdit }: CannedResponsesTableProps) {
  const router = useRouter();
  const [creating, setCreating] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  async function handleDelete(response: CannedResponseRow) {
    if (!window.confirm(`Delete the canned response "${response.title}"?`)) return;
    setBusyId(response.id);
    const result = await postJson(`/api/canned-responses/${response.id}`, "DELETE");
    setBusyId(null);
    if (result.ok) {
      toast.success("Canned response deleted.");
      router.refresh();
    } else {
      toast.error(result.error ?? "Failed to delete canned response.");
    }
  }

  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="flex justify-end">
          <Button data-testid="canned-response-new-button" onClick={() => setCreating(true)}>
            New canned response
          </Button>
        </div>
      )}

      <div className="rounded-md border">
        <Table data-testid="canned-responses-table">
          <TableHeader>
            <TableRow>
              <TableHead>Title</TableHead>
              <TableHead>Language</TableHead>
              <TableHead>Body</TableHead>
              {canEdit && <TableHead className="text-right">Actions</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {cannedResponses.length === 0 && (
              <TableRow>
                <TableCell colSpan={canEdit ? 4 : 3}>
                  <EmptyState
                    icon={MessageSquareText}
                    title="No canned responses yet"
                    description="Add reusable reply snippets agents can insert into inbox messages without retyping them."
                  />
                </TableCell>
              </TableRow>
            )}
            {cannedResponses.map((response) => (
              <TableRow key={response.id} data-testid={`canned-response-row-${response.id}`}>
                <TableCell className="font-medium">{response.title}</TableCell>
                <TableCell>
                  <Badge variant="outline">{response.language.toUpperCase()}</Badge>
                </TableCell>
                <TableCell className="max-w-md truncate text-sm text-muted-foreground">{response.body}</TableCell>
                {canEdit && (
                  <TableCell className="text-right">
                    <Button
                      data-testid={`canned-response-delete-${response.id}`}
                      variant="destructive"
                      size="sm"
                      disabled={busyId === response.id}
                      onClick={() => handleDelete(response)}
                    >
                      Delete
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {creating && (
        <CreateDialog
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

function CreateDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = React.useState("");
  const [body, setBody] = React.useState("");
  const [language, setLanguage] = React.useState<"en" | "ur">("en");
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    const result = await postJson("/api/canned-responses", "POST", { title, body, language });
    setSaving(false);

    if (!result.ok) {
      setError(result.error ?? "Failed to save canned response.");
      return;
    }
    toast.success("Canned response added.");
    onSaved();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="canned-response-dialog" className="sm:max-w-lg">
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New canned response</DialogTitle>
            <DialogDescription>Add a reusable reply snippet for the inbox composer.</DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="canned-response-title">Title</Label>
            <Input
              id="canned-response-title"
              data-testid="canned-response-title-input"
              required
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="canned-response-language">Language</Label>
            <Select
              id="canned-response-language"
              data-testid="canned-response-language-select"
              value={language}
              onChange={(event) => setLanguage(event.target.value as "en" | "ur")}
            >
              <option value="en">English</option>
              <option value="ur">Roman Urdu</option>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="canned-response-body">Body</Label>
            <Textarea
              id="canned-response-body"
              data-testid="canned-response-body-input"
              required
              rows={4}
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" data-testid="canned-response-save-button" disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
