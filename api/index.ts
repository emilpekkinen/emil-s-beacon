import type { IncomingMessage, ServerResponse } from "node:http";
import { contextFromEnv } from "./_lib/context.js";
import type { Req } from "./_lib/http.js";
import { handle } from "./_lib/router.js";

const MAX_BODY_BYTES = 256 * 1024;

const readRawBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

const parseBody = async (req: IncomingMessage): Promise<unknown> => {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  // Vercel's Node helpers may already have parsed the body.
  const preParsed = (req as IncomingMessage & { body?: unknown }).body;
  if (preParsed !== undefined && typeof preParsed !== "string" && !Buffer.isBuffer(preParsed)) return preParsed;
  const raw = typeof preParsed === "string" ? preParsed : Buffer.isBuffer(preParsed) ? preParsed.toString("utf8") : await readRawBody(req);
  if (!raw) return undefined;
  const type = String(req.headers["content-type"] ?? "");
  try {
    if (type.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(raw));
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const host = first(req.headers["x-forwarded-host"]) ?? req.headers.host ?? "localhost";
  const proto = first(req.headers["x-forwarded-proto"])?.split(",")[0] ?? (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ? "http" : "https");
  const url = new URL(req.url ?? "/", `${proto}://${host}`);

  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(", ") : value;
  }

  let body: unknown;
  try {
    body = await parseBody(req);
  } catch {
    res.statusCode = 413;
    res.end();
    return;
  }

  const request: Req = {
    method: req.method === "HEAD" ? "GET" : (req.method ?? "GET"),
    path: url.pathname,
    query: url.searchParams,
    headers,
    body,
    ip: first(req.headers["x-real-ip"]) ?? first(req.headers["x-forwarded-for"])?.split(",")[0]?.trim() ?? "unknown",
    baseUrl: (process.env.PUBLIC_BASE_URL ?? url.origin).replace(/\/+$/, ""),
  };

  const response = await handle(() => contextFromEnv(), request);
  res.statusCode = response.status;
  for (const [key, value] of Object.entries(response.headers)) res.setHeader(key, value);
  res.end(req.method === "HEAD" ? undefined : response.body);
}
