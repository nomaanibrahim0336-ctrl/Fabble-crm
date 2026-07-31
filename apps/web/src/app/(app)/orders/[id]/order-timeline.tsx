import { History } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";

export interface TimelineEvent {
  id: string;
  event: string;
  detail: Record<string, unknown> | null;
  actor: string | null;
  created_at: string;
}

const EVENT_LABELS: Record<string, string> = {
  status_changed: "Status changed",
  note_added: "Note added",
  whatsapp_sent: "WhatsApp message sent",
  courier_update: "Courier update",
  refund_recorded: "Refund recorded",
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function describe(event: TimelineEvent): string {
  const detail = event.detail ?? {};
  switch (event.event) {
    case "status_changed": {
      const from = typeof detail.from === "string" ? detail.from : "?";
      const to = typeof detail.to === "string" ? detail.to : "?";
      const reason = typeof detail.reason === "string" ? ` — ${detail.reason}` : "";
      return `${from} → ${to}${reason}`;
    }
    case "note_added":
      return typeof detail.note === "string" ? detail.note : "";
    case "refund_recorded": {
      const prev = typeof detail.previous_refund === "number" ? detail.previous_refund : null;
      const next = typeof detail.new_refund === "number" ? detail.new_refund : null;
      const reason = typeof detail.reason === "string" ? ` — ${detail.reason}` : "";
      if (next === null) return "";
      const change = prev !== null && prev !== next ? ` (was ${prev.toFixed(2)})` : "";
      return `Total refunded set to ${next.toFixed(2)}${change}${reason}`;
    }
    default:
      return Object.keys(detail).length > 0 ? JSON.stringify(detail) : "";
  }
}

export function OrderTimeline({ events }: { events: TimelineEvent[] }) {
  if (events.length === 0) {
    return <EmptyState icon={History} title="No activity yet" description="Status changes and updates will show up here." />;
  }

  return (
    <ul className="space-y-3">
      {events.map((event) => (
        <li key={event.id} className="flex flex-col gap-0.5 border-l-2 border-muted pl-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">{EVENT_LABELS[event.event] ?? event.event}</span>
            <span className="text-xs text-muted-foreground">{formatDate(event.created_at)}</span>
          </div>
          {describe(event) && <p className="text-muted-foreground">{describe(event)}</p>}
          {event.actor && <p className="text-xs text-muted-foreground">by {event.actor}</p>}
        </li>
      ))}
    </ul>
  );
}
