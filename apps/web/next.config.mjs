/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@fabble/shared"],
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "cdn.shopify.com" },
      { protocol: "https", hostname: "*.myshopify.com" },
    ],
  },
  env: {
    // Mirror server-side Supabase vars to the NEXT_PUBLIC_ names the browser
    // client (src/lib/supabase/client.ts) reads, so a single .env works.
    NEXT_PUBLIC_SUPABASE_URL:
      process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? "",
    NEXT_PUBLIC_SUPABASE_ANON_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
      process.env.SUPABASE_ANON_KEY ??
      "",
  },
};

export default nextConfig;
