import type { Metadata } from "next";
import { Inter, Lexend } from "next/font/google";
import NextTopLoader from "nextjs-toploader";
import { Toaster } from "sonner";

import { getBranding } from "@/lib/branding";

import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });
const lexend = Lexend({ subsets: ["latin"], variable: "--font-display" });

export async function generateMetadata(): Promise<Metadata> {
  const branding = await getBranding();
  return {
    title: {
      default: branding.appName,
      template: `%s | ${branding.appName}`,
    },
    description: branding.tagline,
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          // Runs before paint to avoid a flash of the wrong theme. Mirrors
          // the logic in @/lib/theme.ts (duplicated since this must run
          // synchronously before any React/module code loads).
          dangerouslySetInnerHTML={{
            __html:
              "try{var t=localStorage.getItem('theme');var dark=t==='dark'||t==='dark-charcoal'||t==='sunset-dark'||t==='commerce-dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(dark){document.documentElement.classList.add('dark')}if(t==='dark-charcoal'){document.documentElement.setAttribute('data-theme-variant','charcoal')}else if(t==='sunset'||t==='sunset-dark'){document.documentElement.setAttribute('data-theme-variant','sunset')}else if(t==='commerce'||t==='commerce-dark'){document.documentElement.setAttribute('data-theme-variant','commerce')}}catch(e){}",
          }}
        />
      </head>
      <body className={`${inter.className} ${inter.variable} ${lexend.variable}`}>
        <NextTopLoader
          color="#3b82f6"
          height={3}
          shadow="0 0 10px #2563eb, 0 0 6px #3b82f6"
          showSpinner={false}
          easing="ease"
          speed={300}
        />
        {children}
        <Toaster position="top-right" richColors closeButton />
      </body>
    </html>
  );
}
