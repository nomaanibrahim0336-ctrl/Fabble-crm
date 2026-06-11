import { redirect } from "next/navigation";

import { Sidebar } from "@/components/layout/sidebar";
import { getCurrentProfile } from "@/lib/auth";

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

  return (
    <div className="flex min-h-screen">
      <Sidebar
        userName={auth.profile.full_name ?? auth.user.email ?? "Unknown user"}
        role={auth.profile.role}
      />
      <main className="flex-1 overflow-y-auto p-6">{children}</main>
    </div>
  );
}
