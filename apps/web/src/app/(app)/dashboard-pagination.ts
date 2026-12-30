/** Read all PostgREST pages in a stable order supplied by the caller. */
export async function loadDashboardPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<{ data: T[] | null; error: { message: string } | null }> {
  const pageSize = 500;
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const result = await fetchPage(from, from + pageSize - 1);
    if (result.error) return { data: null, error: result.error };
    if (!result.data) return { data: null, error: { message: "Dashboard query returned no data" } };
    rows.push(...result.data);
    if (result.data.length < pageSize) return { data: rows, error: null };
  }
}
