import { HttpError } from "./http.js";
import { MemoryStore, UpstashStore, type Store } from "./store.js";

export interface Ctx {
  store: Store;
  /** Secret for signing sessions and encrypting stored credentials. */
  secret: string;
  adminPassword: string;
  fetch: typeof fetch;
  now: () => number;
}

let devStore: MemoryStore | undefined;

/** Builds the context from environment variables; throws a 503 when the deployment is not configured. */
export const contextFromEnv = (env: NodeJS.ProcessEnv = process.env): Ctx => {
  const secret = env.HEALTH_SECRET;
  const adminPassword = env.HEALTH_ADMIN_PASSWORD;
  const url = env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN;

  const missing = [
    !secret && "HEALTH_SECRET",
    !adminPassword && "HEALTH_ADMIN_PASSWORD",
    !(url && token) && env.HEALTH_DEV_MEMORY_STORE !== "1" && "KV_REST_API_URL / KV_REST_API_TOKEN",
  ].filter(Boolean);
  if (!secret || !adminPassword || missing.length) {
    // The details go to the server log only; visitors just learn it is unavailable.
    console.error(`Health backend is not configured. Missing: ${missing.join(", ")}`);
    throw new HttpError(503, "The health backend is not set up yet.");
  }

  const store: Store = url && token ? new UpstashStore(url, token) : (devStore ??= new MemoryStore());
  return { store, secret, adminPassword, fetch: globalThis.fetch, now: Date.now };
};

export const getJson = async <T>(store: Store, key: string): Promise<T | null> => {
  const raw = await store.get(key);
  if (raw === null) return null;
  try {
    // Upstash may hand back already-parsed JSON for values that look like JSON.
    return (typeof raw === "string" ? JSON.parse(raw) : raw) as T;
  } catch {
    return null;
  }
};

export const setJson = (store: Store, key: string, value: unknown, opts?: { ex?: number; nx?: boolean }) =>
  store.set(key, JSON.stringify(value), opts);

/** Fixed-window rate limit. Returns false when the limit is exceeded. */
export const rateLimit = async (ctx: Ctx, bucket: string, limit: number, windowSeconds: number): Promise<boolean> => {
  const key = `h:rl:${bucket}`;
  const count = await ctx.store.incr(key);
  if (count === 1) await ctx.store.expire(key, windowSeconds);
  return count <= limit;
};
