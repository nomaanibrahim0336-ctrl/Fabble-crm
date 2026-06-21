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
    <html lang="en">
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
