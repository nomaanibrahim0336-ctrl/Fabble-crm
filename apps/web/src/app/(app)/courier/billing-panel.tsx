"use client";

import * as React from "react";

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

interface PaymentDetail {
  cnNumber: string;
  billingMethod: string;
  status: string;
  paymentMethod: string;
  message: string;
  slipLink: string | null;
}

interface ShippingCharge {
  cnNumber: string;
  weightCharged: string;
  shipmentCharges: string;
  codHandlingCharges: string;
}

interface Invoice {
  chequeNo: string;
  chequeDate: string;
  chequeHolderName: string;
  amount: string;
  bankName: string;
  paymentMethodName: string;
  payStatusName: string;
}

interface ShipperDetail {
  name: string;
  contactPerson: string;
  email: string;
  phone: string;
  address: string;
  bankName: string;
  bankAccountNo: string;
  bankAccountTitle: string;
}

/**
 * "Billing" tab: financial reconciliation against Leopards — either look up
 * payment/charge details for specific CNs, or browse the list of
 * cheques/transfers Leopards has issued to us.
 */
export function BillingPanel() {
  const [cnInput, setCnInput] = React.useState("");
  const [payments, setPayments] = React.useState<PaymentDetail[] | null>(null);
  const [charges, setCharges] = React.useState<ShippingCharge[] | null>(null);
  const [invoices, setInvoices] = React.useState<Invoice[] | null>(null);
  const [shipper, setShipper] = React.useState<ShipperDetail | null>(null);
  const [loadingInvoices, setLoadingInvoices] = React.useState(true);
  const [lookupLoading, setLookupLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/courier/account");
        const payload = (await response.json().catch(() => null)) as
          | { shipper?: ShipperDetail[]; error?: { message?: string } }
          | null;
        if (cancelled || !response.ok) return;
        setShipper(payload?.shipper?.[0] ?? null);
      } catch {
        // Account info is supplementary; ignore failures silently.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/courier/billing");
        const payload = (await response.json().catch(() => null)) as
          | { invoices?: Invoice[]; error?: { message?: string } }
          | null;
        if (cancelled) return;
        if (!response.ok) {
          setError(payload?.error?.message ?? `Request failed (${response.status}).`);
          return;
        }
        setInvoices(payload?.invoices ?? []);
      } catch {
        if (!cancelled) setError("Network error — please try again.");
      } finally {
        if (!cancelled) setLoadingInvoices(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function lookupCns() {
    const cnNumbers = cnInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (cnNumbers.length === 0) {
      setError("Enter one or more CN numbers, separated by commas.");
      return;
    }
    setError(null);
    setLookupLoading(true);
    try {
      const response = await fetch(`/api/courier/billing?cn_numbers=${encodeURIComponent(cnNumbers.join(","))}`);
      const payload = (await response.json().catch(() => null)) as
        | { payments?: PaymentDetail[]; charges?: ShippingCharge[]; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      setPayments(payload?.payments ?? []);
      setCharges(payload?.charges ?? []);
    } catch {
      setError("Network error — please try again.");
    } finally {
      setLookupLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {shipper && (
        <div className="rounded-md border p-4 text-sm">
          <p className="mb-2 font-medium">Account on file with Leopards</p>
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            <p>
              <span className="text-muted-foreground">Shipper:</span> {shipper.name} ({shipper.contactPerson})
            </p>
            <p>
              <span className="text-muted-foreground">Phone:</span> {shipper.phone}
            </p>
            <p>
              <span className="text-muted-foreground">Settlement bank:</span> {shipper.bankName || "—"}
            </p>
            <p>
              <span className="text-muted-foreground">Account:</span> {shipper.bankAccountTitle} ·{" "}
              {shipper.bankAccountNo || "—"}
            </p>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <p className="text-sm font-medium">Look up payment & charges by CN</p>
        <div className="flex gap-2">
          <Input
            placeholder="CN numbers, comma-separated"
            value={cnInput}
            onChange={(e) => setCnInput(e.target.value)}
            className="max-w-md"
          />
          <Button type="button" size="sm" disabled={lookupLoading} onClick={lookupCns}>
            {lookupLoading ? "Looking up…" : "Look up"}
          </Button>
        </div>
      </div>

      {payments && charges && (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>CN #</TableHead>
                <TableHead>Payment status</TableHead>
                <TableHead>Payment method</TableHead>
                <TableHead className="text-right">Weight charged</TableHead>
                <TableHead className="text-right">Shipment charges</TableHead>
                <TableHead className="text-right">COD handling</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payments.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-sm text-muted-foreground">
                    No results for those CN numbers.
                  </TableCell>
                </TableRow>
              ) : (
                payments.map((p) => {
                  const charge = charges.find((c) => c.cnNumber === p.cnNumber);
                  return (
                    <TableRow key={p.cnNumber}>
                      <TableCell className="font-medium">{p.cnNumber}</TableCell>
                      <TableCell>{p.status || "—"}</TableCell>
                      <TableCell>{p.paymentMethod || "—"}</TableCell>
                      <TableCell className="text-right">{charge?.weightCharged ?? "—"}</TableCell>
                      <TableCell className="text-right">{charge?.shipmentCharges ?? "—"}</TableCell>
                      <TableCell className="text-right">{charge?.codHandlingCharges ?? "—"}</TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <div className="space-y-2">
        <p className="text-sm font-medium">Recent invoices (cheques / transfers from Leopards)</p>
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Cheque/transfer #</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Holder</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Bank</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loadingInvoices ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-sm text-muted-foreground">
                    Loading…
                  </TableCell>
                </TableRow>
              ) : !invoices || invoices.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-sm text-muted-foreground">
                    No invoices found.
                  </TableCell>
                </TableRow>
              ) : (
                invoices.map((inv, i) => (
                  <TableRow key={`${inv.chequeNo}-${i}`}>
                    <TableCell className="font-medium">{inv.chequeNo}</TableCell>
                    <TableCell>{inv.chequeDate}</TableCell>
                    <TableCell>{inv.chequeHolderName}</TableCell>
                    <TableCell className="text-right">{inv.amount}</TableCell>
                    <TableCell>{inv.bankName}</TableCell>
                    <TableCell>{inv.paymentMethodName}</TableCell>
                    <TableCell>{inv.payStatusName}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}
