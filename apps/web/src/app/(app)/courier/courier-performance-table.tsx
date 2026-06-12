import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import type { CourierPerformanceRow } from "./courier-data";

function formatPercent(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

function formatDays(value: number | null): string {
  return value === null ? "—" : value.toFixed(1);
}

/**
 * Per-courier, per-city delivery performance table (spec 6.7): delivery
 * success %, return % and average delivery days, computed from the
 * shipments in the current Courier module date range.
 */
export function CourierPerformanceTable({ rows }: { rows: CourierPerformanceRow[] }) {
  return (
    <div className="rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Courier</TableHead>
            <TableHead>City</TableHead>
            <TableHead className="text-right">Shipments</TableHead>
            <TableHead className="text-right">Delivered</TableHead>
            <TableHead className="text-right">Returned</TableHead>
            <TableHead className="text-right">Success rate</TableHead>
            <TableHead className="text-right">Return rate</TableHead>
            <TableHead className="text-right">Avg. delivery days</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={8} className="text-center text-sm text-muted-foreground">
                No shipments found.
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => (
              <TableRow key={`${row.courier}::${row.city}`}>
                <TableCell className="font-medium">{row.courierLabel}</TableCell>
                <TableCell>{row.city}</TableCell>
                <TableCell className="text-right">{row.total}</TableCell>
                <TableCell className="text-right">{row.delivered}</TableCell>
                <TableCell className="text-right">{row.returned}</TableCell>
                <TableCell className="text-right">{formatPercent(row.successRate)}</TableCell>
                <TableCell className="text-right">{formatPercent(row.returnRate)}</TableCell>
                <TableCell className="text-right">{formatDays(row.avgDeliveryDays)}</TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}
