import type { LucideIcon } from "lucide-react";

import { NavControls } from "@/components/layout/nav-controls";
import { ThemeToggle } from "@/components/ui/theme-toggle";

export type PageHeaderAccent = "blue" | "violet" | "teal" | "amber" | "rose";

const ACCENT_CLASSES: Record<PageHeaderAccent, string> = {
  blue: "bg-primary/10 text-primary ring-1 ring-primary/15",
  violet: "bg-violet-500/10 text-violet-600 ring-1 ring-violet-500/15 dark:text-violet-400",
  teal: "bg-teal-500/10 text-teal-600 ring-1 ring-teal-500/15 dark:text-teal-400",
  amber: "bg-amber-500/10 text-amber-700 ring-1 ring-amber-500/15 dark:text-amber-400",
  rose: "bg-rose-500/10 text-rose-600 ring-1 ring-rose-500/15 dark:text-rose-400",
};

interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  icon?: LucideIcon;
  accent?: PageHeaderAccent;
}

export function PageHeader({ title, description, actions, icon: Icon, accent = "blue" }: PageHeaderProps) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex items-start gap-3">
        {Icon ? (
          <span
            className={`mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${ACCENT_CLASSES[accent]}`}
          >
            <Icon className="h-5 w-5" />
          </span>
        ) : null}
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-bold tracking-tight">{title}</h1>
          {description ? (
            <p className="text-sm text-muted-foreground">{description}</p>
          ) : null}
        </div>
      </div>
      <div className="flex items-center gap-2">
        {actions}
        {/* Hidden on mobile — the app's mobile topbar already shows these. */}
        <NavControls className="hidden lg:flex" />
        <ThemeToggle />
      </div>
    </div>
  );
}
