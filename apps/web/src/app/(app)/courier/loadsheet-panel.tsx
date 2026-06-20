"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** "Load Sheets" tab: bundles CNs into a printable Leopards pickup manifest. */
export function LoadsheetPanel() {
  const [cnInput, setCnInput] = React.useState("");
  const [loadSheetId, setLoadSheetId] = React.useState<string | null>(null);
  const [generating, setGenerating] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function generate() {
    const cnNumbers = cnInput
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (cnNumbers.length === 0) {
      setError("Enter one or more CN numbers, separated by commas.");
      return;
    }
    setError(null);
    setLoadSheetId(null);
    setGenerating(true);
    try {
      const response = await fetch("/api/courier/loadsheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cn_numbers: cnNumbers }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { load_sheet_id?: string; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      setLoadSheetId(payload?.load_sheet_id ?? null);
    } catch {
      setError("Network error — please try again.");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Bundle a batch of consignments into a Leopards load sheet — the manifest handed to the pickup rider — then
        print it.
      </p>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-2">
        <Input
          placeholder="CN numbers, comma or space-separated"
          value={cnInput}
          onChange={(e) => setCnInput(e.target.value)}
          className="max-w-lg"
        />
        <Button type="button" size="sm" disabled={generating} onClick={generate}>
          {generating ? "Generating…" : "Generate load sheet"}
        </Button>
      </div>

      {loadSheetId && (
        <div className="rounded-md border p-4 text-sm">
          <p>
            Load sheet <span className="font-medium">#{loadSheetId}</span> generated.
          </p>
          <Button asChild type="button" size="sm" variant="outline" className="mt-2">
            <a href={`/api/courier/loadsheet/${loadSheetId}`} target="_blank" rel="noreferrer">
              Download PDF
            </a>
          </Button>
        </div>
      )}
    </div>
  );
}
