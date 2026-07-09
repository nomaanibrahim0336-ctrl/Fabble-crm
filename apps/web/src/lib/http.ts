/** Small JSON-fetch helper shared by client components that call our own API routes. */
export async function postJson(
  url: string,
  method: "POST" | "PATCH" | "DELETE" = "POST",
  body?: unknown,
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  try {
    const response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null);
    if (response.ok) return { ok: true, data: payload };
    const error = (payload as { error?: { message?: string } } | null)?.error?.message;
    return { ok: false, error: error ?? `Request failed (${response.status}).` };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}
