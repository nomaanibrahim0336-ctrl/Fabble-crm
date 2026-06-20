import { createClient } from "@/lib/supabase/server";

/**
 * Workspace branding (spec: white-label). Stored as a singleton row in
 * `app_settings` and rendered in the sidebar, mobile header, login screen and
 * browser title. Readable by anyone (incl. the unauthenticated login page).
 */
export interface Branding {
  appName: string;
  tagline: string;
  logoUrl: string | null;
  /** Optional image shown faded behind the dashboard (Settings → Branding). */
  backgroundImageUrl: string | null;
  /** Fade strength for the background image, 0-100 (% opacity). */
  backgroundOpacity: number;
}

export const DEFAULT_BRANDING: Branding = {
  appName: "Fabble CRM",
  tagline: "Ecommerce Operations Hub",
  logoUrl: null,
  backgroundImageUrl: null,
  backgroundOpacity: 12,
};

/**
 * Reads the singleton branding row. Falls back to {@link DEFAULT_BRANDING} when
 * the row is missing or the query fails (e.g. before the migration has run) so
 * the app never breaks on a branding lookup.
 */
export async function getBranding(): Promise<Branding> {
  try {
    const supabase = createClient();
    const { data } = await supabase
      .from("app_settings")
      .select("app_name, app_tagline, logo_url, background_image_url, background_opacity")
      .eq("id", true)
      .maybeSingle<{
        app_name: string;
        app_tagline: string | null;
        logo_url: string | null;
        background_image_url: string | null;
        background_opacity: number | null;
      }>();

    if (!data) return DEFAULT_BRANDING;
    return {
      appName: data.app_name?.trim() || DEFAULT_BRANDING.appName,
      tagline: data.app_tagline?.trim() || DEFAULT_BRANDING.tagline,
      logoUrl: data.logo_url || null,
      backgroundImageUrl: data.background_image_url || null,
      backgroundOpacity: data.background_opacity ?? DEFAULT_BRANDING.backgroundOpacity,
    };
  } catch {
    return DEFAULT_BRANDING;
  }
}
