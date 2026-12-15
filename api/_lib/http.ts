export interface Req {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  /** Parsed JSON or form body; `undefined` when there is none or it failed to parse. */
  body: unknown;
  ip: string;
  /** Public origin of this deployment, no trailing slash. */
  baseUrl: string;
}

export interface Res {
  status: number;
  headers: Record<string, string | string[]>;
  body?: string;
}

export const json = (status: number, data: unknown, headers: Record<string, string | string[]> = {}): Res => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  body: JSON.stringify(data),
});

export const text = (status: number, body: string, headers: Record<string, string | string[]> = {}): Res => ({
  status,
  headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers },
  body,
});

export const redirect = (location: string, headers: Record<string, string | string[]> = {}): Res => ({
  status: 302,
  headers: { location, "cache-control": "no-store", ...headers },
});

export const empty = (status: number, headers: Record<string, string | string[]> = {}): Res => ({
  status,
  headers: { "cache-control": "no-store", ...headers },
});

export const bodyObject = (req: Req): Record<string, unknown> =>
  req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? (req.body as Record<string, unknown>)
    : {};

export const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

export const parseCookies = (header: string | undefined): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
};

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
