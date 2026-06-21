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
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-muted/40 p-4">
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            "radial-gradient(50% 40% at 20% 0%, rgba(37,99,235,0.12), transparent 70%), radial-gradient(50% 40% at 80% 100%, rgba(59,130,246,0.10), transparent 70%)",
        }}
      />
      <div className="relative mb-6 flex flex-col items-center text-center">
        {branding.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={branding.logoUrl}
            alt={branding.appName}
            className="mb-3 h-14 w-auto max-w-[220px] object-contain"
          />
        ) : (
          <h1 className="font-display text-2xl font-bold tracking-tight">{branding.appName}</h1>
        )}
        <p className="text-sm text-muted-foreground">{branding.tagline}</p>
      </div>
      <div className="relative w-full max-w-sm animate-fade-in">{children}</div>
    </div>
  );
}
