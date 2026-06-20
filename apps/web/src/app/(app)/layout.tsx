import { redirect } from "next/navigation";

import { AppShell } from "@/components/layout/app-shell";
import { getCurrentProfile } from "@/lib/auth";
import { getBranding } from "@/lib/branding";

/**
 * Protected shell for all module pages. The middleware already redirects
 * anonymous visitors, but we re-check here (defence in depth) and load the
 * profile for the sidebar footer + role-based nav.
 */
export default async function AppLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const auth = await getCurrentProfile();
  if (!auth) {
    redirect("/login");
  }

  const branding = await getBranding();

  return (
    <AppShell
      userName={auth.profile.full_name ?? auth.user.email ?? "Unknown user"}
      role={auth.profile.role}
      appName={branding.appName}
      logoUrl={branding.logoUrl}
      backgroundImageUrl={branding.backgroundImageUrl}
      backgroundOpacity={branding.backgroundOpacity}
    >
      {children}
    </AppShell>
  );
}
