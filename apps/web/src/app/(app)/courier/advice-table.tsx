"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { COURIER_LABELS } from "@fabble/shared";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import type { AdviceItem } from "@/app/api/courier/advice/route";

/**
 * "Action Required" tab: packets a courier is holding for our instruction,
 * usually after a failed delivery attempt. Covers both Leopards
 * (`shipperAdviceList`, a real courier-side queue) and PostEx (synthesized
 * from our own failed-attempt shipments, since PostEx has no equivalent
 * list endpoint — see the GET handler in `/api/courier/advice`). For each
 * one we can submit 'RA' (try delivery again) or 'RT' (return to shipper
 * now) with a remark.
 */
export function AdviceTable({ items }: { items: AdviceItem[] }) {
  const router = useRouter();
  const [remarks, setRemarks] = React.useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function submit(item: AdviceItem, status: "RA" | "RT") {
    const remark = remarks[item.id]?.trim();
    if (!remark) {
      setError("Add a remark before submitting an instruction.");
      return;
    }
    setError(null);
    setSubmittingId(item.id);
    try {
      const response = await fetch("/api/courier/advice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [{ id: item.id, courier: item.courier, cn_number: item.cnNumber, status, remarks: remark }],
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      toast.success(status === "RA" ? "Retry delivery instruction sent." : "Return-to-us instruction sent.");
      router.refresh();
    } catch {
      setError("Network error — please try again.");
    } finally {
      setSubmittingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Packets awaiting your instruction after a failed delivery attempt — from Leopards&apos; courier-side queue or
        PostEx shipments we&apos;ve tracked as failed attempts. Choose{" "}
        <span className="font-medium text-foreground">Retry delivery</span> to attempt delivery again, or{" "}
        <span className="font-medium text-foreground">Return to us</span> to stop it short of a full return cycle.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Courier</TableHead>
              <TableHead>CN #</TableHead>
              <TableHead>Consignee</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Remark</TableHead>
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-sm text-muted-foreground">
                  Nothing requires action right now.
                </TableCell>
              </TableRow>
            ) : (
              items.map((item) => (
                <TableRow key={`${item.courier}-${item.id}`}>
                  <TableCell className="text-sm text-muted-foreground">{COURIER_LABELS[item.courier]}</TableCell>
                  <TableCell className="font-medium">{item.cnNumber}</TableCell>
                  <TableCell>
                    <div>{item.consigneeName}</div>
                    <div className="text-xs text-muted-foreground">{item.consigneeMobile}</div>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{item.reason || item.status}</TableCell>
                  <TableCell>
                    <Input
                      placeholder="Reason for this instruction"
                      value={remarks[item.id] ?? ""}
                      onChange={(e) => setRemarks((prev) => ({ ...prev, [item.id]: e.target.value }))}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={submittingId === item.id}
                        onClick={() => submit(item, "RA")}
                      >
                        Retry delivery
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={submittingId === item.id}
                        onClick={() => submit(item, "RT")}
                      >
                        Return to us
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
