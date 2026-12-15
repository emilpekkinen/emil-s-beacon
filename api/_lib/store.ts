/** Minimal key-value store interface, backed by Upstash Redis in production. */
export interface Store {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, opts?: { ex?: number; nx?: boolean }): Promise<boolean>;
  del(...keys: string[]): Promise<void>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<void>;
  lpush(key: string, value: string): Promise<void>;
  ltrim(key: string, start: number, stop: number): Promise<void>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  sadd(key: string, member: string): Promise<void>;
  srem(key: string, member: string): Promise<void>;
  smembers(key: string): Promise<string[]>;
}

export class UpstashStore implements Store {
  constructor(private url: string, private token: string) {}

  private async cmd<T>(...args: (string | number)[]): Promise<T> {
    const response = await fetch(this.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
    const payload = (await response.json().catch(() => ({}))) as { result?: T; error?: string };
    if (!response.ok || payload.error) {
      throw new Error(`Storage error: ${payload.error ?? response.status}`);
    }
    return payload.result as T;
  }

  get(key: string) {
    return this.cmd<string | null>("GET", key);
  }
  async set(key: string, value: string, opts: { ex?: number; nx?: boolean } = {}) {
    const args: (string | number)[] = ["SET", key, value];
    if (opts.ex) args.push("EX", opts.ex);
    if (opts.nx) args.push("NX");
    return (await this.cmd<string | null>(...args)) === "OK";
  }
  async del(...keys: string[]) {
    if (keys.length) await this.cmd("DEL", ...keys);
  }
  incr(key: string) {
    return this.cmd<number>("INCR", key);
  }
  async expire(key: string, seconds: number) {
    await this.cmd("EXPIRE", key, seconds);
  }
  async lpush(key: string, value: string) {
    await this.cmd("LPUSH", key, value);
  }
  async ltrim(key: string, start: number, stop: number) {
    await this.cmd("LTRIM", key, start, stop);
  }
  lrange(key: string, start: number, stop: number) {
    return this.cmd<string[]>("LRANGE", key, start, stop);
  }
  async sadd(key: string, member: string) {
    await this.cmd("SADD", key, member);
  }
  async srem(key: string, member: string) {
    await this.cmd("SREM", key, member);
  }
  smembers(key: string) {
    return this.cmd<string[]>("SMEMBERS", key);
  }
}

/** In-memory store for tests and local development without Redis. */
export class MemoryStore implements Store {
  private data = new Map<string, { value: string | string[] | Set<string>; expiresAt?: number }>();

  private entry(key: string) {
    const found = this.data.get(key);
    if (found?.expiresAt && found.expiresAt <= Date.now()) {
      this.data.delete(key);
      return undefined;
    }
    return found;
  }

  async get(key: string) {
    const value = this.entry(key)?.value;
    return typeof value === "string" ? value : null;
  }
  async set(key: string, value: string, opts: { ex?: number; nx?: boolean } = {}) {
    if (opts.nx && this.entry(key)) return false;
    this.data.set(key, { value, expiresAt: opts.ex ? Date.now() + opts.ex * 1000 : undefined });
    return true;
  }
  async del(...keys: string[]) {
    for (const key of keys) this.data.delete(key);
  }
  async incr(key: string) {
    const found = this.entry(key);
    const next = Number(typeof found?.value === "string" ? found.value : 0) + 1;
    this.data.set(key, { value: String(next), expiresAt: found?.expiresAt });
    return next;
  }
  async expire(key: string, seconds: number) {
    const found = this.entry(key);
    if (found) found.expiresAt = Date.now() + seconds * 1000;
  }
  private list(key: string): string[] {
    const found = this.entry(key);
    if (Array.isArray(found?.value)) return found.value;
    const created: string[] = [];
    this.data.set(key, { value: created });
    return created;
  }
  async lpush(key: string, value: string) {
    this.list(key).unshift(value);
  }
  async ltrim(key: string, start: number, stop: number) {
    const list = this.list(key);
    this.data.set(key, { value: list.slice(start, stop + 1) });
  }
  async lrange(key: string, start: number, stop: number) {
    return this.list(key).slice(start, stop < 0 ? undefined : stop + 1);
  }
  private setOf(key: string): Set<string> {
    const found = this.entry(key);
    if (found?.value instanceof Set) return found.value;
    const created = new Set<string>();
    this.data.set(key, { value: created });
    return created;
  }
  async sadd(key: string, member: string) {
    this.setOf(key).add(member);
  }
  async srem(key: string, member: string) {
    this.setOf(key).delete(member);
  }
  async smembers(key: string) {
    return [...this.setOf(key)];
  }
}
