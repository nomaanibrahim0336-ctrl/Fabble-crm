import { getBranding } from "@/lib/branding";

/**
 * Minimal centered layout for /login and /signup — no app sidebar. Shows the
 * workspace branding (logo + name + tagline) above the auth card.
 */
export default async function AuthLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const branding = await getBranding();

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-muted/40 p-4">
      <div className="mb-6 flex flex-col items-center text-center">
        {branding.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={branding.logoUrl}
            alt={branding.appName}
            className="mb-3 h-14 w-auto max-w-[220px] object-contain"
          />
        ) : (
          <h1 className="text-2xl font-bold tracking-tight">{branding.appName}</h1>
        )}
        <p className="text-sm text-muted-foreground">{branding.tagline}</p>
      </div>
      <div className="w-full max-w-sm">{children}</div>
    </div>
  );
}
