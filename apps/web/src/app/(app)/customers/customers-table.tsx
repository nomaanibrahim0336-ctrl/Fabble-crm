"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { COD_RISK_SCORE_LABELS, COD_RISK_SCORES, type CodRiskScore } from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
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

export interface CustomerRow {
  id: string;
  full_name: string | null;
  phone: string | null;
  city: string | null;
  total_orders: number;
  total_spent: number;
  total_returned: number;
  cod_risk_score: CodRiskScore | null;
  last_order_at: string | null;
  tags: string[] | null;
}

export const RISK_BADGE_CLASS: Record<CodRiskScore, string> = {
  low: "border-transparent bg-emerald-100 text-emerald-800",
  medium: "border-transparent bg-amber-100 text-amber-800",
  high: "border-transparent bg-red-100 text-red-800",
  blocked: "border-transparent bg-red-200 text-red-900",
};

function formatCurrency(value: number | null): string {
  if (value === null) return "—";
  return `Rs ${value.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString();
}

export function CustomersTable({
  customers,
  total,
  page,
  pageSize,
  filters,
}: {
  customers: CustomerRow[];
  total: number;
  page: number;
  pageSize: number;
  filters: { risk?: CodRiskScore; segment?: string; q: string };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [search, setSearch] = React.useState(filters.q);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  function updateParams(updates: Record<string, string | undefined>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  function onSearchSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    updateParams({ q: search.trim() || undefined });
  }

  function goToPage(nextPage: number) {
    const params = new URLSearchParams(searchParams.toString());
    if (nextPage > 1) params.set("page", String(nextPage));
    else params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <form onSubmit={onSearchSubmit} className="flex items-end gap-2">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="customers-search">
              Search
            </label>
            <Input
              id="customers-search"
              data-testid="customers-search-input"
              placeholder="Name, phone or city"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-56"
            />
          </div>
          <Button data-testid="customers-search-button" type="submit" variant="outline" size="sm">
            Search
          </Button>
        </form>

        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="customers-risk">
            COD risk
          </label>
          <Select
            id="customers-risk"
            value={filters.risk ?? ""}
            onChange={(e) => updateParams({ risk: e.target.value || undefined })}
            className="w-40"
          >
            <option value="">All</option>
            {COD_RISK_SCORES.map((risk) => (
              <option key={risk} value={risk}>
                {COD_RISK_SCORE_LABELS[risk]}
              </option>
            ))}
          </Select>
        </div>

        <div className="flex gap-2">
          <Button
            type="button"
            variant={filters.segment === "repeat" ? "default" : "outline"}
            size="sm"
            onClick={() =>
              updateParams({ segment: filters.segment === "repeat" ? undefined : "repeat" })
            }
          >
            Repeat buyers
          </Button>
        </div>

        {(filters.risk || filters.segment || filters.q) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch("");
              router.push(pathname);
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead>City</TableHead>
              <TableHead className="text-right">Orders</TableHead>
              <TableHead className="text-right">Spent</TableHead>
              <TableHead className="text-right">Returns</TableHead>
              <TableHead>Risk</TableHead>
              <TableHead>Last order</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {customers.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-center text-sm text-muted-foreground">
                  No customers found.
                </TableCell>
              </TableRow>
            ) : (
              customers.map((customer) => (
                <TableRow key={customer.id}>
                  <TableCell className="font-medium">
                    <Link href={`/customers/${customer.id}`} className="hover:underline">
                      {customer.full_name ?? "—"}
                    </Link>
                    {customer.tags && customer.tags.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {customer.tags.map((tag) => (
                          <Badge key={tag} variant="outline" className="text-xs">
                            {tag}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>{customer.phone ?? "—"}</TableCell>
                  <TableCell>{customer.city ?? "—"}</TableCell>
                  <TableCell className="text-right">{customer.total_orders}</TableCell>
                  <TableCell className="text-right">{formatCurrency(customer.total_spent)}</TableCell>
                  <TableCell className="text-right">{customer.total_returned}</TableCell>
                  <TableCell>
                    <Badge className={RISK_BADGE_CLASS[customer.cod_risk_score ?? "low"]}>
                      {COD_RISK_SCORE_LABELS[customer.cod_risk_score ?? "low"]}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDate(customer.last_order_at)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {total === 0
            ? "0 customers"
            : `Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}
        </span>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => goToPage(page - 1)}
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => goToPage(page + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
