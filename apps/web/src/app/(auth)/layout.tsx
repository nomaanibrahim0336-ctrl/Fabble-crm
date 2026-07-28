import { getBranding } from "@/lib/branding";

/**
 * Minimal centered layout for /login and /signup — no app sidebar. Shows the
 * workspace branding (logo + name + tagline) above the auth card. Flat
 * Polaris-style canvas (no blue glow overlays).
 */
export default async function AuthLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const branding = await getBranding();

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-background p-4">
      <div className="relative mb-6 flex flex-col items-center text-center">
        {branding.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={branding.logoUrl}
            alt={branding.appName}
            className="mb-3 h-14 w-auto max-w-[220px] object-contain"
          />
        ) : (
          <h1 className="text-xl font-semibold tracking-tight text-foreground">{branding.appName}</h1>
        )}
        <p className="text-sm text-muted-foreground">{branding.tagline}</p>
      </div>
      <div className="relative w-full max-w-sm animate-fade-in">{children}</div>
    </div>
  );
}
