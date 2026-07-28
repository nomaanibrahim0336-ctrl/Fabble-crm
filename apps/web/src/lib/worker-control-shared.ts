export type WorkerMode = "auto" | "manual" | "off";

export interface WorkerState {
  mode: WorkerMode;
  configured: boolean;
  running: boolean;
  runningCount: number;
  desiredCount: number;
  ok?: boolean;
  message?: string;
}

export const WORKER_MODE_LABELS: Record<WorkerMode, string> = {
  auto: "Auto (sleep when idle)",
  manual: "Manual (Sync Now only)",
  off: "Off",
};

export async function parseWorkerApiJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { error: { message: "Server returned a non-JSON response. Please reload and try again." } };
  }
}
