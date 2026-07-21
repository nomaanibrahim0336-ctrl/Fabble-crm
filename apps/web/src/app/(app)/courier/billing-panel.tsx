"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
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

interface PostExPaymentStatus {
  orderRefNumber: string;
  trackingNumber: string;
  settled: boolean;
  settlementDate: string | null;
  upfrontPaymentDate: string | null;
}

interface PostExPickupAddress {
  addressCode: string;
  cityName: string;
  address: string;
  contactPersonName: string;
}

interface PostExUnbookedOrder {
  trackingNumber: string;
  orderRefNumber: string;
  customerName: string;
  customerPhone: string;
  cityName: string;
  invoicePayment: number;
  transactionDate: string;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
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
  const [postexPickupAddresses, setPostexPickupAddresses] = React.useState<PostExPickupAddress[]>([]);
  const [loadingInvoices, setLoadingInvoices] = React.useState(true);
  const [lookupLoading, setLookupLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [postexCnInput, setPostexCnInput] = React.useState("");
  const [postexPayments, setPostexPayments] = React.useState<PostExPaymentStatus[] | null>(null);
  const [postexLookupLoading, setPostexLookupLoading] = React.useState(false);
  const [postexError, setPostexError] = React.useState<string | null>(null);

  const [unbookedFrom, setUnbookedFrom] = React.useState(() => isoDate(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)));
  const [unbookedTo, setUnbookedTo] = React.useState(() => isoDate(new Date()));
  const [unbookedOrders, setUnbookedOrders] = React.useState<PostExUnbookedOrder[] | null>(null);
  const [unbookedLoading, setUnbookedLoading] = React.useState(false);
  const [unbookedError, setUnbookedError] = React.useState<string | null>(null);

  const [addAddressOpen, setAddAddressOpen] = React.useState(false);
  const [addAddressForm, setAddAddressForm] = React.useState({
    address: "",
    address_type_id: "2",
    city_name: "",
    contact_person_name: "",
    phone1: "",
    phone2: "",
  });
  const [addAddressPending, setAddAddressPending] = React.useState(false);
  const [addAddressError, setAddAddressError] = React.useState<string | null>(null);
  const [addAddressSuccess, setAddAddressSuccess] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/courier/account");
        const payload = (await response.json().catch(() => null)) as
          | { shipper?: ShipperDetail[]; postex_pickup_addresses?: PostExPickupAddress[]; error?: { message?: string } }
          | null;
        if (cancelled || !response.ok) return;
        setShipper(payload?.shipper?.[0] ?? null);
        setPostexPickupAddresses(payload?.postex_pickup_addresses ?? []);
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

  async function lookupPostExCns() {
    const cnNumbers = postexCnInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (cnNumbers.length === 0) {
      setPostexError("Enter one or more PostEx tracking numbers, separated by commas.");
      return;
    }
    setPostexError(null);
    setPostexLookupLoading(true);
    try {
      const response = await fetch(
        `/api/courier/billing?courier=postex&cn_numbers=${encodeURIComponent(cnNumbers.join(","))}`,
      );
      const payload = (await response.json().catch(() => null)) as
        | { payments?: PostExPaymentStatus[]; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setPostexError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      setPostexPayments(payload?.payments ?? []);
    } catch {
      setPostexError("Network error — please try again.");
    } finally {
      setPostexLookupLoading(false);
    }
  }

  async function lookupUnbookedOrders() {
    setUnbookedError(null);
    setUnbookedLoading(true);
    try {
      const response = await fetch(
        `/api/courier/unbooked?from=${encodeURIComponent(unbookedFrom)}&to=${encodeURIComponent(unbookedTo)}`,
      );
      const payload = (await response.json().catch(() => null)) as
        | { orders?: PostExUnbookedOrder[]; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setUnbookedError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      setUnbookedOrders(payload?.orders ?? []);
    } catch {
      setUnbookedError("Network error — please try again.");
    } finally {
      setUnbookedLoading(false);
    }
  }

  async function submitAddAddress(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAddAddressError(null);
    setAddAddressSuccess(false);
    setAddAddressPending(true);
    try {
      const response = await fetch("/api/courier/pickup-address", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: addAddressForm.address,
          address_type_id: Number(addAddressForm.address_type_id),
          city_name: addAddressForm.city_name,
          contact_person_name: addAddressForm.contact_person_name,
          phone1: addAddressForm.phone1,
          phone2: addAddressForm.phone2,
        }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!response.ok) {
        setAddAddressError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      setAddAddressSuccess(true);
      setAddAddressForm({ address: "", address_type_id: "2", city_name: "", contact_person_name: "", phone1: "", phone2: "" });
      setAddAddressOpen(false);
      // Refresh the account panel's pickup-address list.
      const accountResponse = await fetch("/api/courier/account");
      const accountPayload = (await accountResponse.json().catch(() => null)) as
        | { postex_pickup_addresses?: PostExPickupAddress[] }
        | null;
      if (accountResponse.ok) setPostexPickupAddresses(accountPayload?.postex_pickup_addresses ?? []);
    } catch {
      setAddAddressError("Network error — please try again.");
    } finally {
      setAddAddressPending(false);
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

      <div className="rounded-md border p-4 text-sm">
        <div className="mb-2 flex items-center justify-between">
          <p className="font-medium">PostEx pickup addresses on file</p>
          <Button type="button" size="sm" variant="outline" onClick={() => setAddAddressOpen((v) => !v)}>
            {addAddressOpen ? "Cancel" : "Add address"}
          </Button>
        </div>
        {postexPickupAddresses.length > 0 ? (
          <div className="space-y-2">
            {postexPickupAddresses.map((addr) => (
              <p key={addr.addressCode}>
                <span className="font-medium">{addr.cityName}</span> — {addr.address} (
                <span className="text-muted-foreground">code: {addr.addressCode || "—"}</span>, contact:{" "}
                {addr.contactPersonName || "—"})
              </p>
            ))}
          </div>
        ) : (
          !addAddressOpen && <p className="text-muted-foreground">No PostEx pickup addresses on file yet.</p>
        )}

        {addAddressOpen && (
          <form onSubmit={submitAddAddress} className="mt-4 space-y-3 border-t pt-4">
            {addAddressError && (
              <p role="alert" className="text-sm text-destructive">
                {addAddressError}
              </p>
            )}
            {addAddressSuccess && <p className="text-sm text-emerald-600">Pickup address created.</p>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                placeholder="Warehouse address"
                value={addAddressForm.address}
                onChange={(e) => setAddAddressForm((f) => ({ ...f, address: e.target.value }))}
                required
                className="sm:col-span-2"
              />
              <Input
                placeholder="City"
                value={addAddressForm.city_name}
                onChange={(e) => setAddAddressForm((f) => ({ ...f, city_name: e.target.value }))}
                required
              />
              <Select
                value={addAddressForm.address_type_id}
                onChange={(e) => setAddAddressForm((f) => ({ ...f, address_type_id: e.target.value }))}
              >
                <option value="2">Pickup</option>
                <option value="1">Return</option>
              </Select>
              <Input
                placeholder="Contact person name"
                value={addAddressForm.contact_person_name}
                onChange={(e) => setAddAddressForm((f) => ({ ...f, contact_person_name: e.target.value }))}
                required
              />
              <Input
                placeholder="Phone 1"
                value={addAddressForm.phone1}
                onChange={(e) => setAddAddressForm((f) => ({ ...f, phone1: e.target.value }))}
                required
              />
              <Input
                placeholder="Phone 2"
                value={addAddressForm.phone2}
                onChange={(e) => setAddAddressForm((f) => ({ ...f, phone2: e.target.value }))}
                required
              />
            </div>
            <Button type="submit" size="sm" disabled={addAddressPending}>
              {addAddressPending ? "Creating…" : "Create pickup address"}
            </Button>
          </form>
        )}
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">PostEx un-booked orders (created but not yet picked up)</p>
        <p className="text-xs text-muted-foreground">
          Queried live from PostEx, not our own database — a reconciliation check for orders that drifted between the
          two systems.
        </p>
        {unbookedError && (
          <p role="alert" className="text-sm text-destructive">
            {unbookedError}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="date"
            value={unbookedFrom}
            onChange={(e) => setUnbookedFrom(e.target.value)}
            className="max-w-[10rem]"
          />
          <span className="text-sm text-muted-foreground">to</span>
          <Input type="date" value={unbookedTo} onChange={(e) => setUnbookedTo(e.target.value)} className="max-w-[10rem]" />
          <Button type="button" size="sm" disabled={unbookedLoading} onClick={lookupUnbookedOrders}>
            {unbookedLoading ? "Looking up…" : "Look up"}
          </Button>
        </div>
        {unbookedOrders && (
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tracking #</TableHead>
                  <TableHead>Order ref</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>City</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {unbookedOrders.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-sm text-muted-foreground">
                      No un-booked orders in that range.
                    </TableCell>
                  </TableRow>
                ) : (
                  unbookedOrders.map((o) => (
                    <TableRow key={o.trackingNumber}>
                      <TableCell className="font-medium">{o.trackingNumber}</TableCell>
                      <TableCell>{o.orderRefNumber || "—"}</TableCell>
                      <TableCell>
                        <div>{o.customerName}</div>
                        <div className="text-xs text-muted-foreground">{o.customerPhone}</div>
                      </TableCell>
                      <TableCell>{o.cityName || "—"}</TableCell>
                      <TableCell className="text-right">{o.invoicePayment}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{o.transactionDate || "—"}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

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

      <div className="space-y-2 border-t pt-6">
        <p className="text-sm font-medium">PostEx COD settlement status</p>
        <p className="text-xs text-muted-foreground">
          PostEx has no bulk invoice history like Leopards — look up settlement status per tracking number
          (comma-separated, up to 20 at a time).
        </p>
        {postexError && (
          <p role="alert" className="text-sm text-destructive">
            {postexError}
          </p>
        )}
        <div className="flex gap-2">
          <Input
            placeholder="PostEx tracking numbers, comma-separated"
            value={postexCnInput}
            onChange={(e) => setPostexCnInput(e.target.value)}
            className="max-w-md"
          />
          <Button type="button" size="sm" disabled={postexLookupLoading} onClick={lookupPostExCns}>
            {postexLookupLoading ? "Looking up…" : "Look up"}
          </Button>
        </div>
        {postexPayments && (
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tracking #</TableHead>
                  <TableHead>Order ref</TableHead>
                  <TableHead>Settled?</TableHead>
                  <TableHead>Settlement date</TableHead>
                  <TableHead>Upfront payment date</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {postexPayments.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-sm text-muted-foreground">
                      No results for those tracking numbers.
                    </TableCell>
                  </TableRow>
                ) : (
                  postexPayments.map((p) => (
                    <TableRow key={p.trackingNumber}>
                      <TableCell className="font-medium">{p.trackingNumber}</TableCell>
                      <TableCell>{p.orderRefNumber || "—"}</TableCell>
                      <TableCell>{p.settled ? "Settled" : "Unsettled"}</TableCell>
                      <TableCell>{p.settlementDate || "—"}</TableCell>
                      <TableCell>{p.upfrontPaymentDate || "—"}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  );
}
