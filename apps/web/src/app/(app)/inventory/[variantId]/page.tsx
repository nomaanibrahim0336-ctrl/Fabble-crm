import { notFound } from "next/navigation";

import {
  INVENTORY_MOVEMENT_REASON_LABELS,
  type InventoryMovementReason,
} from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getCurrentProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Variant inventory" };
export const dynamic = "force-dynamic";

interface VariantRow {
  id: string;
  product_id: string | null;
  sku: string | null;
  option1: string | null;
  option2: string | null;
}

interface ProductRow {
  id: string;
  title: string | null;
}

interface LocationRow {
  id: string;
  name: string;
}

interface InventoryLevelRow {
  location_id: string;
  available: number;
  committed: number;
  reorder_point: number | null;
}

interface MovementRow {
  id: string;
  location_id: string | null;
  delta: number;
  reason: string | null;
  reference_type: string | null;
  reference_id: string | null;
  user_id: string | null;
  created_at: string;
}

interface ProfileRow {
  id: string;
  full_name: string | null;
}

function variantLabel(variant: VariantRow): string {
  const parts = [variant.option1, variant.option2].filter(Boolean);
  return parts.length > 0 ? parts.join(" / ") : variant.sku ?? "Default";
}

export default async function InventoryVariantPage({
  params,
}: {
  params: { variantId: string };
}) {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  const supabase = createClient();

  const { data: variant } = await supabase
    .from("variants")
    .select("id, product_id, sku, option1, option2")
    .eq("id", params.variantId)
    .maybeSingle<VariantRow>();

  if (!variant) notFound();

  const [{ data: product }, { data: locations }, { data: levels }, { data: movements }] =
    await Promise.all([
      variant.product_id
        ? supabase
            .from("products")
            .select("id, title")
            .eq("id", variant.product_id)
            .maybeSingle<ProductRow>()
        : Promise.resolve({ data: null }),
      supabase.from("locations").select("id, name").order("is_default", { ascending: false }),
      supabase
        .from("inventory_levels")
        .select("location_id, available, committed, reorder_point")
        .eq("variant_id", variant.id),
      supabase
        .from("inventory_movements")
        .select("id, location_id, delta, reason, reference_type, reference_id, user_id, created_at")
        .eq("variant_id", variant.id)
        .order("created_at", { ascending: false })
        .limit(200),
    ]);

  const locationRows = (locations ?? []) as LocationRow[];
  const levelRows = (levels ?? []) as InventoryLevelRow[];
  const movementRows = (movements ?? []) as MovementRow[];

  const userIds = Array.from(
    new Set(movementRows.map((m) => m.user_id).filter((id): id is string => Boolean(id))),
  );
  const { data: profiles } =
    userIds.length > 0
      ? await supabase.from("profiles").select("id, full_name").in("id", userIds)
      : { data: [] as ProfileRow[] };

  const profileById = new Map((profiles ?? []).map((p) => [p.id, p as ProfileRow]));
  const locationById = new Map(locationRows.map((l) => [l.id, l]));
  const levelByLocation = new Map(levelRows.map((l) => [l.location_id, l]));

  return (
    <div className="space-y-6">
      <PageHeader
        title={variantLabel(variant)}
        description={product?.title ? `${product.title} — ${variant.sku ?? "no SKU"}` : variant.sku ?? "Variant"}
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Stock by location</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Location</TableHead>
                  <TableHead className="text-right">Available</TableHead>
                  <TableHead className="text-right">Committed</TableHead>
                  <TableHead className="text-right">Reorder point</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {locationRows.map((location) => {
                  const level = levelByLocation.get(location.id);
                  return (
                    <TableRow key={location.id}>
                      <TableCell className="font-medium">{location.name}</TableCell>
                      <TableCell className="text-right">{level?.available ?? 0}</TableCell>
                      <TableCell className="text-right">{level?.committed ?? 0}</TableCell>
                      <TableCell className="text-right text-muted-foreground">
                        {level?.reorder_point ?? "—"}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Movement history</CardTitle>
        </CardHeader>
        <CardContent>
          {movementRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No inventory movements recorded yet.</p>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Location</TableHead>
                    <TableHead className="text-right">Change</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead>Reference</TableHead>
                    <TableHead>By</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {movementRows.map((movement) => {
                    const location = movement.location_id ? locationById.get(movement.location_id) : null;
                    const profile = movement.user_id ? profileById.get(movement.user_id) : null;
                    return (
                      <TableRow key={movement.id}>
                        <TableCell className="text-muted-foreground">
                          {new Date(movement.created_at).toLocaleString()}
                        </TableCell>
                        <TableCell>{location?.name ?? "—"}</TableCell>
                        <TableCell
                          className={`text-right font-medium ${movement.delta >= 0 ? "text-emerald-700" : "text-destructive"}`}
                        >
                          {movement.delta >= 0 ? `+${movement.delta}` : movement.delta}
                        </TableCell>
                        <TableCell>
                          {movement.reason
                            ? INVENTORY_MOVEMENT_REASON_LABELS[movement.reason as InventoryMovementReason] ??
                              movement.reason
                            : "—"}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {movement.reference_type
                            ? `${movement.reference_type}${movement.reference_id ? ` (${movement.reference_id.slice(0, 8)})` : ""}`
                            : "—"}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {profile?.full_name ?? (movement.user_id ? "—" : "System")}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
