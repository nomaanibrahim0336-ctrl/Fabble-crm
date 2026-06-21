import type { LucideIcon } from "lucide-react";
import { Inbox } from "lucide-react";

interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: React.ReactNode;
  className?: string;
}

/**
 * Shared empty-state graphic: a soft gradient blob behind an icon, used
 * anywhere a list/table has nothing to show (no plain "No X yet." text).
 */
export function EmptyState({ title, description, icon: Icon = Inbox, action, className }: EmptyStateProps) {
  return (
    <div className={`flex flex-col items-center justify-center gap-3 py-10 text-center ${className ?? ""}`}>
      <div className="relative flex h-16 w-16 items-center justify-center">
        <span
          className="absolute inset-0 rounded-full opacity-60"
          style={{
            backgroundImage: "radial-gradient(circle, rgba(37,99,235,0.16), transparent 70%)",
          }}
        />
        <span className="relative inline-flex h-12 w-12 items-center justify-center rounded-full bg-blue-50 text-blue-500">
          <Icon className="h-6 w-6" />
        </span>
      </div>
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
