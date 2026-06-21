"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { COD_RISK_SCORE_LABELS, COD_RISK_SCORES, type CodRiskScore } from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ThunderLoader } from "@/components/ui/thunder-loader";

async function patchJson(
  url: string,
  body: unknown,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.ok) return { ok: true };
    const payload = (await response.json().catch(() => null)) as
      | { error?: { message?: string } }
      | null;
    return { ok: false, error: payload?.error?.message ?? `Request failed (${response.status}).` };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}

export function CustomerProfile({
  customerId,
  notes,
  tags,
  codRiskScore,
  readOnly,
}: {
  customerId: string;
  notes: string | null;
  tags: string[];
  codRiskScore: CodRiskScore | null;
  readOnly: boolean;
}) {
  const router = useRouter();
  const [notesValue, setNotesValue] = React.useState(notes ?? "");
  const [tagsValue, setTagsValue] = React.useState(tags.join(", "));
  const [risk, setRisk] = React.useState<CodRiskScore>(codRiskScore ?? "low");
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState(false);

  if (readOnly) {
    return (
      <div className="space-y-3 text-sm">
        <div>
          <p className="text-muted-foreground">Notes</p>
          <p className="whitespace-pre-wrap">{notes || "—"}</p>
        </div>
        <div>
          <p className="text-muted-foreground">Tags</p>
          {tags.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-1">
              {tags.map((tag) => (
                <Badge key={tag} variant="outline">
                  {tag}
                </Badge>
              ))}
            </div>
          ) : (
            <p>—</p>
          )}
        </div>
      </div>
    );
  }

  async function save() {
    setError(null);
    setSaved(false);
    setSaving(true);
    const result = await patchJson(`/api/customers/${customerId}`, {
      notes: notesValue.trim() || null,
      tags: tagsValue
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
      cod_risk_score: risk,
    });
    setSaving(false);
    if (!result.ok) {
      const message = result.error ?? "Something went wrong.";
      setError(message);
      toast.error(message);
      return;
    }
    setSaved(true);
    toast.success("Customer profile saved.");
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="customer-notes">Notes</Label>
        <Textarea
          id="customer-notes"
          value={notesValue}
          onChange={(e) => setNotesValue(e.target.value)}
          placeholder="Internal notes about this customer..."
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="customer-tags">Tags</Label>
        <Input
          id="customer-tags"
          value={tagsValue}
          onChange={(e) => setTagsValue(e.target.value)}
          placeholder="VIP, Karachi, Wholesale (comma-separated)"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="customer-risk">COD risk score</Label>
        <Select
          id="customer-risk"
          value={risk}
          onChange={(e) => setRisk(e.target.value as CodRiskScore)}
        >
          {COD_RISK_SCORES.map((score) => (
            <option key={score} value={score}>
              {COD_RISK_SCORE_LABELS[score]}
            </option>
          ))}
        </Select>
        <p className="text-xs text-muted-foreground">
          `blocked` manually prevents new orders from this customer (spec 6.3). `low`/`medium`/`high`
          are normally derived from return history.
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {saved && !error && <p className="text-sm text-emerald-700">Saved.</p>}
      <Button size="sm" onClick={save} disabled={saving}>
        {saving ? <ThunderLoader className="mr-2 h-4 w-4" /> : null}
        {saving ? "Saving…" : "Save"}
      </Button>
    </div>
  );
}
