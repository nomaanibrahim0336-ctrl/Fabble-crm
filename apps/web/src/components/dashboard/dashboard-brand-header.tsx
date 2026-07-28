import { cn } from "@/lib/utils";

interface DashboardBrandHeaderProps {
  appName: string;
  tagline: string;
  logoUrl: string | null;
  logoSizePx: number;
  className?: string;
}

/** Centered logo + custom tagline shown at the top of the dashboard home page. */
export function DashboardBrandHeader({
  appName,
  tagline,
  logoUrl,
  logoSizePx,
  className,
}: DashboardBrandHeaderProps) {
  const trimmedTagline = tagline.trim();
  if (!logoUrl && !trimmedTagline) return null;

  return (
    <section
      className={cn(
        "dashboard-brand-header dash-item flex w-full flex-col items-center justify-center px-4 py-3 text-center sm:py-4",
        className,
      )}
      aria-label="Workspace branding"
    >
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={logoUrl}
          alt={appName}
          className="max-w-[min(100%,20rem)] object-contain"
          style={{ height: logoSizePx, width: "auto" }}
        />
      ) : (
        <p className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">{appName}</p>
      )}
      {trimmedTagline ? (
        <p className="mt-2 max-w-xl text-sm font-medium leading-snug text-muted-foreground sm:text-[0.9375rem]">
          {trimmedTagline}
        </p>
      ) : null}
    </section>
  );
}
