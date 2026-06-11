/**
 * Minimal centered layout for /login and /signup — no app sidebar.
 */
export default function AuthLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-muted/40 p-4">
      <div className="mb-6 text-center">
        <h1 className="text-2xl font-bold tracking-tight">Fabble CRM</h1>
        <p className="text-sm text-muted-foreground">
          Ecommerce Operations Hub
        </p>
      </div>
      <div className="w-full max-w-sm">{children}</div>
    </div>
  );
}
