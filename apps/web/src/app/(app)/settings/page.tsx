import Link from "next/link";
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Building2,
  Cable,
  Clock,
  MessageSquareText,
  Palette,
  Truck,
  Users,
  Zap,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Settings" };

const SETTINGS = [
  {
    href: "/settings/branding",
    title: "Branding & appearance",
    description: "Workspace identity, dashboard background and personal theme.",
    icon: Palette,
    accent: "text-primary bg-primary/10",
  },
  {
    href: "/settings/integrations",
    title: "Integrations",
    description: "Connect storefronts, couriers, messaging and advertising channels.",
    icon: Cable,
    accent: "text-violet-600 bg-violet-500/10 dark:text-violet-400",
  },
  {
    href: "/settings/team",
    title: "Team & permissions",
    description: "Invite operators and manage access by role.",
    icon: Users,
    accent: "text-teal-600 bg-teal-500/10 dark:text-teal-400",
  },
  {
    href: "/settings/templates",
    title: "Message templates",
    description: "Manage approved WhatsApp templates for customer communication.",
    icon: MessageSquareText,
    accent: "text-amber-700 bg-amber-500/10 dark:text-amber-400",
  },
  {
    href: "/settings/canned-responses",
    title: "Canned responses",
    description: "Create reusable replies for faster inbox handling.",
    icon: Building2,
    accent: "text-rose-600 bg-rose-500/10 dark:text-rose-400",
  },
  {
    href: "/settings/fulfillment-automation",
    title: "Order Fulfillment Automation",
    description: "WhatsApp-button-gated verification, packing, courier booking and delivery tracking — automatic or manual, per stage.",
    icon: Truck,
    accent: "text-sky-600 bg-sky-500/10 dark:text-sky-400",
  },
  {
    href: "/settings/automation-activity",
    title: "Automation Activity",
    description: "Live feed of every automation run across the workspace.",
    icon: Zap,
    accent: "text-orange-600 bg-orange-500/10 dark:text-orange-400",
  },
  {
    href: "/settings/automation-clock",
    title: "Automation Clock",
    description: "Courier, Inbox, Meta, Shopify sync timings plus scanners and schedule tick.",
    icon: Clock,
    accent: "text-indigo-600 bg-indigo-500/10 dark:text-indigo-400",
  },
  {
    href: "/settings/automation-analytics",
    title: "Automation Analytics",
    description: "Daily / hourly / per-action rollups with CSV and XLSX export.",
    icon: BarChart3,
    accent: "text-cyan-600 bg-cyan-500/10 dark:text-cyan-400",
  },
  {
    href: "/settings/system-health",
    title: "System health",
    description: "Worker mode, service status, queues and failed jobs.",
    icon: Activity,
    accent: "text-emerald-600 bg-emerald-500/10 dark:text-emerald-400",
  },
] as const;

export default function SettingsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Shape how your workspace looks, connects and operates."
        icon={Building2}
        accent="violet"
      />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {SETTINGS.map((item, index) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              className="dash-item rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              style={{ animationDelay: `${index * 45}ms` }}
            >
              <Card className="hover-lift group h-full overflow-hidden">
                <CardHeader className="space-y-4">
                  <div className="flex items-start justify-between gap-4">
                    <span className={`inline-flex h-11 w-11 items-center justify-center rounded-xl ${item.accent}`}>
                      <Icon className="h-5 w-5" />
                    </span>
                    <ArrowUpRight className="h-4 w-4 text-muted-foreground transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-primary" />
                  </div>
                  <div className="space-y-1.5">
                    <CardTitle className="text-base">{item.title}</CardTitle>
                    <CardDescription className="leading-relaxed">{item.description}</CardDescription>
                  </div>
                </CardHeader>
              </Card>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
