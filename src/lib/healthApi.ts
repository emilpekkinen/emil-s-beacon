export interface Category {
  id: string;
  label: string;
  description: string;
  shared: boolean;
}

export interface Grant {
  id: string;
  clientName: string;
  redirectHost: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface HealthState {
  oura: {
    hasCredentials: boolean;
    clientId: string | null;
    connected: boolean;
    connectedAt: number | null;
    redirectUri: string;
  };
  categories: Category[];
  mcp: { enabled: boolean; url: string };
  grants: Grant[];
}

export interface DaySummary {
  day: string;
  sleep_score: number | null;
  readiness_score: number | null;
  activity_score: number | null;
  total_sleep_hours: number | null;
  time_in_bed_hours: number | null;
  sleep_efficiency: number | null;
  average_hrv: number | null;
  lowest_heart_rate: number | null;
  temperature_deviation: number | null;
  steps: number | null;
  active_calories: number | null;
}

export interface LogEntry {
  at: number;
  client: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  ms: number;
  error?: string;
}

/** React Query key for the health page state. */
export const STATE_KEY = ["health", "state"];

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const response = await fetch(`/api/${path}`, {
    method,
    credentials: "same-origin",
    headers: method === "GET" ? undefined : { "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, payload?.error ?? `Request failed (${response.status})`);
  }
  return payload as T;
};

export const formatDateTime = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
