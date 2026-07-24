"use client";

import * as Sentry from "@sentry/nextjs";
import NextError from "next/error";
import { useEffect } from "react";

/**
 * Next.js App Router's root-level error boundary -- the only one that can
 * catch an error thrown by the root layout itself (route-segment
 * error.tsx files can't). Must render its own <html>/<body> since it
 * replaces the entire root layout when triggered. Sentry's own build-time
 * check recommends this file; without it, render errors above the normal
 * error boundaries go unreported.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html>
      <body>
        <NextError statusCode={0} />
      </body>
    </html>
  );
}
