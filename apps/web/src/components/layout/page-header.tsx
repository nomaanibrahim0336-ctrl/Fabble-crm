import type { LucideIcon } from "lucide-react";

import { NavControls } from "@/components/layout/nav-controls";
import { ThemeToggle } from "@/components/ui/theme-toggle";

export type PageHeaderAccent = "blue" | "violet" | "teal" | "amber" | "rose";

const ACCENT_CLASSES: Record<PageHeaderAccent, string> = {
  blue: "bg-primary/10 text-primary",
  violet: "bg-[hsl(var(--chart-3)/0.12)] text-[hsl(var(--chart-3))]",
  teal: "bg-[hsl(var(--chart-1)/0.12)] text-[hsl(var(--chart-1))]",
  amber: "bg-[hsl(var(--chart-4)/0.12)] text-[hsl(var(--chart-4))]",
  rose: "bg-[hsl(var(--chart-5)/0.12)] text-[hsl(var(--chart-5))]",
};

interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  icon?: LucideIcon;
  accent?: PageHeaderAccent;
}

/** Polaris-style page chrome shared across CRM modules. */
export function PageHeader({ title, description, actions, icon: Icon, accent = "blue" }: PageHeaderProps) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
      <div className="flex items-start gap-3">
        {Icon ? (
          <span
            className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${ACCENT_CLASSES[accent]}`}
          >
            <Icon className="h-4 w-4" />
          </span>
        ) : null}
        <div className="space-y-0.5">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">{title}</h1>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
      </div>
      <div className="flex items-center gap-2">
        {actions}
        <NavControls className="hidden lg:flex" />
        <ThemeToggle />
      </div>
    </div>
  );
}
