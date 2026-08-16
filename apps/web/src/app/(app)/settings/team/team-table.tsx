"use client";

import * as React from "react";
import { toast } from "sonner";
import { ROLES, type Role } from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import { setMemberActive, updateMemberRole } from "./actions";

export interface TeamMember {
  id: string;
  full_name: string | null;
  email: string | null;
  role: Role;
  is_active: boolean;
}

interface TeamTableProps {
  members: TeamMember[];
  /** The signed-in owner — own row is read-only (no self-demote/lock-out). */
  currentUserId: string;
}

export function TeamTable({ members, currentUserId }: TeamTableProps) {
  const [error, setError] = React.useState<string | null>(null);
  const [pendingId, setPendingId] = React.useState<string | null>(null);

  async function run(
    memberId: string,
    action: () => Promise<{ ok: boolean; error?: string }>,
    successMessage: string,
  ) {
    setError(null);
    setPendingId(memberId);
    const result = await action();
    if (!result.ok) {
      setError(result.error ?? "Something went wrong.");
    } else {
      toast.success(successMessage);
    }
    setPendingId(null);
  }

  return (
    <div className="space-y-3">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((member) => {
              const isSelf = member.id === currentUserId;
              const isPending = pendingId === member.id;
              return (
                <TableRow key={member.id}>
                  <TableCell className="font-medium">
                    {member.full_name ?? "—"}
                    {isSelf && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        (you)
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {member.email ?? "—"}
                  </TableCell>
                  <TableCell>
                    {isSelf ? (
                      <Badge variant="secondary" className="capitalize">
                        {member.role}
                      </Badge>
                    ) : (
                      <Select
                        aria-label={`Role for ${member.full_name ?? member.email ?? member.id}`}
                        className="h-9 w-32 capitalize"
                        value={member.role}
                        disabled={isPending}
                        onChange={(e) =>
                          run(
                            member.id,
                            () => updateMemberRole(member.id, e.target.value),
                            "Role updated.",
                          )
                        }
                      >
                        {ROLES.map((role) => (
                          <option key={role} value={role} className="capitalize">
                            {role}
                          </option>
                        ))}
                      </Select>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant={member.is_active ? "default" : "destructive"}>
                      {member.is_active ? "Active" : "Deactivated"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    {!isSelf && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isPending}
                        onClick={() =>
                          run(
                            member.id,
                            () => setMemberActive(member.id, !member.is_active),
                            member.is_active ? "Member deactivated." : "Member reactivated.",
                          )
                        }
                      >
                        {member.is_active ? "Deactivate" : "Reactivate"}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
