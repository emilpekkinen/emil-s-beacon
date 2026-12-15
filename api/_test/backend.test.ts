// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import type { Ctx } from "../_lib/context.js";
import { pkceChallenge, sha256 } from "../_lib/crypto.js";
import type { Req, Res } from "../_lib/http.js";
import { handle } from "../_lib/router.js";
import { MemoryStore } from "../_lib/store.js";

const BASE = "https://www.example.com";
const PASSWORD = "correct horse";

let ctx: Ctx;
let ouraCalls: { url: string; init?: RequestInit }[];
let now: number;
let refreshCount: number;

const ouraFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  ouraCalls.push({ url, init });
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  if (url.startsWith("https://api.ouraring.com/oauth/token")) {
    const form = new URLSearchParams(String(init?.body));
    if (form.get("grant_type") === "refresh_token") refreshCount++;
    return reply(200, { access_token: `oura-access-${refreshCount}`, refresh_token: `oura-refresh-${refreshCount}`, expires_in: 86400 });
  }
  const path = new URL(url).pathname.split("/").pop();
  const day = "2026-01-10";
  const data: Record<string, unknown[]> = {
    daily_sleep: [{ id: "a", day, score: 82, contributors: { deep_sleep: 90 }, timestamp: "t" }],
    sleep: [
      { id: "s1", day, type: "long_sleep", total_sleep_duration: 27000, time_in_bed: 30000, efficiency: 90, average_hrv: 55, lowest_heart_rate: 48, hrv: { items: [1, 2, 3] }, movement_30_sec: "1111" },
      { id: "s2", day, type: "late_nap", total_sleep_duration: 1800, time_in_bed: 2000, efficiency: 80, average_hrv: 40, lowest_heart_rate: 60 },
      { id: "s3", day: "2025-01-01", type: "long_sleep", total_sleep_duration: 1 },
    ],
    daily_readiness: [{ id: "r", day, score: 77, temperature_deviation: -0.2 }],
    daily_activity: [{ id: "x", day, score: 91, steps: 12000, active_calories: 600, class_5_min: "0000", met: { items: [1] } }],
    personal_info: [],
  };
  if (path === "personal_info") return reply(200, { id: "u", age: 30, weight: 80, email: "x@example.com" });
  return reply(200, { data: data[path ?? ""] ?? [], next_token: null });
}) as typeof fetch;

let cookie = "";

const call = async (
  method: string,
  path: string,
  opts: { body?: unknown; headers?: Record<string, string>; form?: boolean } = {},
): // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON keeps the assertions short
  Promise<Res & { data: any }> => {
  const url = new URL(path, BASE);
  const req: Req = {
    method,
    path: url.pathname,
    query: url.searchParams,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(opts.body !== undefined ? { "content-type": opts.form ? "application/x-www-form-urlencoded" : "application/json" } : {}),
      ...opts.headers,
    },
    body: opts.body,
    ip: "1.2.3.4",
    baseUrl: BASE,
  };
  const res = await handle(() => ctx, req);
  return { ...res, data: res.body ? JSON.parse(res.body.startsWith("{") || res.body.startsWith("[") ? res.body : JSON.stringify(res.body)) : undefined };
};

const login = async () => {
  const res = await call("POST", "/api/admin/login", { body: { password: PASSWORD }, headers: { origin: BASE } });
  expect(res.status).toBe(200);
  cookie = String(res.headers["set-cookie"]).split(";")[0];
};

const connectOura = async () => {
  await call("PUT", "/api/admin/oura-credentials", { body: { clientId: "cid", clientSecret: "csecret" } });
  const start = await call("GET", "/api/oura/connect");
  const state = new URL(String(start.headers.location)).searchParams.get("state")!;
  const done = await call("GET", `/api/oura/callback?code=abc&state=${state}`);
  expect(String(done.headers.location)).toContain("oura=connected");
};

/** Runs the whole OAuth dance an MCP client performs and returns its tokens. */
const connectClient = async () => {
  const redirectUri = "https://oauth-redirect.googleusercontent.com/r/test-app";
  const reg = await call("POST", "/api/oauth/register", { body: { client_name: "Gemini", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" } });
  expect(reg.status).toBe(201);
  const verifier = "v".repeat(64);
  const auth = await call("GET", `/api/oauth/authorize?response_type=code&client_id=${reg.data.client_id}&redirect_uri=${encodeURIComponent(redirectUri)}&state=xyz&code_challenge=${pkceChallenge(verifier)}&code_challenge_method=S256`);
  const requestId = new URL(String(auth.headers.location)).searchParams.get("request")!;
  const decision = await call("POST", "/api/oauth/decision", { body: { id: requestId, approve: true }, headers: { origin: BASE } });
  const back = new URL(decision.data.redirect);
  expect(back.origin + back.pathname).toBe(redirectUri);
  expect(back.searchParams.get("state")).toBe("xyz");
  const tokens = await call("POST", "/api/oauth/token", {
    form: true,
    body: { grant_type: "authorization_code", code: back.searchParams.get("code"), client_id: reg.data.client_id, redirect_uri: redirectUri, code_verifier: verifier },
  });
  expect(tokens.status).toBe(200);
  return { clientId: reg.data.client_id as string, code: back.searchParams.get("code")!, verifier, redirectUri, ...tokens.data } as {
    clientId: string; code: string; verifier: string; redirectUri: string; access_token: string; refresh_token: string;
  };
};

const rpc = (token: string, method: string, params?: unknown, notification = false) =>
  call("POST", "/mcp", { body: { jsonrpc: "2.0", ...(notification ? {} : { id: 1 }), method, params }, headers: { authorization: `Bearer ${token}` } });

beforeEach(() => {
  now = Date.parse("2026-01-10T12:00:00Z");
  ouraCalls = [];
  refreshCount = 0;
  cookie = "";
  ctx = { store: new MemoryStore(), secret: "test-secret", adminPassword: PASSWORD, fetch: ouraFetch, now: () => now };
});

describe("admin access", () => {
  it("rejects everything without a session", async () => {
    for (const [method, path] of [["GET", "/api/admin/state"], ["PUT", "/api/admin/sharing"], ["GET", "/api/admin/log"], ["GET", "/api/admin/dashboard"], ["POST", "/api/oauth/decision"], ["GET", "/api/oauth/request?id=x"]]) {
      expect((await call(method, path, { body: method === "GET" ? undefined : {} })).status).toBe(401);
    }
  });

  it("rejects a wrong password and a forged cookie, and locks out after repeated failures", async () => {
    expect((await call("POST", "/api/admin/login", { body: { password: "nope" } })).status).toBe(401);
    cookie = "health_session=eyJleHAiOjk5OTk5OTk5OTk5OTl9.forged";
    expect((await call("GET", "/api/admin/state")).status).toBe(401);
    cookie = "";
    for (let i = 0; i < 8; i++) await call("POST", "/api/admin/login", { body: { password: "nope" } });
    expect((await call("POST", "/api/admin/login", { body: { password: PASSWORD } })).status).toBe(429);
  });

  it("refuses cross-origin writes even with a valid session", async () => {
    await login();
    expect((await call("PUT", "/api/admin/mcp", { body: { enabled: false }, headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await call("PUT", "/api/admin/mcp", { body: { enabled: false }, form: true })).status).toBe(415);
  });

  it("expires sessions", async () => {
    await login();
    expect((await call("GET", "/api/admin/state")).status).toBe(200);
    now += 8 * 24 * 3600 * 1000;
    expect((await call("GET", "/api/admin/state")).status).toBe(401);
  });
});

describe("Oura connection", () => {
  it("stores credentials encrypted and never returns the secret", async () => {
    await login();
    await connectOura();
    const state = await call("GET", "/api/admin/state");
    expect(state.data.oura).toMatchObject({ hasCredentials: true, connected: true, clientId: "cid", redirectUri: `${BASE}/api/oura/callback` });
    expect(state.body).not.toContain("csecret");
    const stored = [await ctx.store.get("h:oura:creds"), await ctx.store.get("h:oura:tokens")].join(" ");
    expect(stored).not.toContain("csecret");
    expect(stored).not.toContain("oura-access");
  });

  it("refreshes an expired token once and sends a User-Agent", async () => {
    await login();
    await connectOura();
    now += 2 * 86400 * 1000;
    const res = await call("GET", "/api/admin/dashboard?days=7");
    expect(res.status).toBe(200);
    expect(refreshCount).toBe(1);
    const dataCalls = ouraCalls.filter((c) => c.url.includes("/usercollection/"));
    expect(dataCalls.length).toBe(4);
    for (const c of dataCalls) {
      expect((c.init?.headers as Record<string, string>)["user-agent"]).toBeTruthy();
      expect((c.init?.headers as Record<string, string>).authorization).toBe("Bearer oura-access-1");
    }
  });

  it("builds the dashboard from the main sleep, ignoring naps", async () => {
    await login();
    await connectOura();
    const res = await call("GET", "/api/admin/dashboard");
    expect(res.data.days).toEqual([
      { day: "2026-01-10", sleep_score: 82, readiness_score: 77, activity_score: 91, total_sleep_hours: 7.5, time_in_bed_hours: 8.33, sleep_efficiency: 90, average_hrv: 55, lowest_heart_rate: 48, temperature_deviation: -0.2, steps: 12000, active_calories: 600 },
    ]);
  });
});

describe("MCP OAuth", () => {
  it("answers unauthenticated requests with a 401 pointing at the metadata", async () => {
    const res = await call("POST", "/mcp", { body: { jsonrpc: "2.0", id: 1, method: "initialize" } });
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
    const meta = await call("GET", "/.well-known/oauth-protected-resource/mcp");
    expect(meta.data).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: [BASE] });
    const as = await call("GET", "/.well-known/oauth-authorization-server");
    expect(as.data).toMatchObject({ issuer: BASE, registration_endpoint: `${BASE}/api/oauth/register`, code_challenge_methods_supported: ["S256"] });
    expect((await call("GET", "/mcp")).status).toBe(401);
  });

  it("needs the owner to be signed in to approve a client", async () => {
    const reg = await call("POST", "/api/oauth/register", { body: { redirect_uris: ["https://a.example/cb"], token_endpoint_auth_method: "none" } });
    const auth = await call("GET", `/api/oauth/authorize?response_type=code&client_id=${reg.data.client_id}&code_challenge=abc&code_challenge_method=S256`);
    expect(String(auth.headers.location)).toMatch(/^https:\/\/www\.example\.com\/health\/authorize\?request=/);
    const id = new URL(String(auth.headers.location)).searchParams.get("request");
    expect((await call("POST", "/api/oauth/decision", { body: { id, approve: true } })).status).toBe(401);
  });

  it("refuses unregistered redirect URIs, missing PKCE and bad registrations", async () => {
    const reg = await call("POST", "/api/oauth/register", { body: { redirect_uris: ["https://a.example/cb"], token_endpoint_auth_method: "none" } });
    const wrong = await call("GET", `/api/oauth/authorize?response_type=code&client_id=${reg.data.client_id}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&code_challenge=abc&code_challenge_method=S256`);
    expect(wrong.status).toBe(400);
    expect(wrong.headers.location).toBeUndefined();
    const noPkce = await call("GET", `/api/oauth/authorize?response_type=code&client_id=${reg.data.client_id}`);
    expect(String(noPkce.headers.location)).toContain("error=invalid_request");
    for (const uris of [["javascript:alert(1)"], ["http://evil.example/cb"], [], "x"]) {
      expect((await call("POST", "/api/oauth/register", { body: { redirect_uris: uris } })).status).toBe(400);
    }
  });

  it("issues tokens once per code, checks PKCE and the client secret", async () => {
    await login();
    const client = await connectClient();
    const replay = await call("POST", "/api/oauth/token", { form: true, body: { grant_type: "authorization_code", code: client.code, client_id: client.clientId, code_verifier: client.verifier } });
    expect(replay.status).toBe(400);

    // Confidential client: wrong secret and wrong verifier are both refused.
    const reg = await call("POST", "/api/oauth/register", { body: { redirect_uris: ["https://a.example/cb"] } });
    expect(reg.data.client_secret).toBeTruthy();
    const auth = await call("GET", `/api/oauth/authorize?response_type=code&client_id=${reg.data.client_id}&code_challenge=${pkceChallenge("right")}&code_challenge_method=S256`);
    const id = new URL(String(auth.headers.location)).searchParams.get("request");
    const decision = await call("POST", "/api/oauth/decision", { body: { id, approve: true } });
    const code = new URL(decision.data.redirect).searchParams.get("code");
    const bad = await call("POST", "/api/oauth/token", { form: true, body: { grant_type: "authorization_code", code, client_id: reg.data.client_id, client_secret: "wrong", code_verifier: "right" } });
    expect(bad.status).toBe(401);
    const basic = `Basic ${Buffer.from(`${reg.data.client_id}:${reg.data.client_secret}`).toString("base64")}`;
    const wrongVerifier = await call("POST", "/api/oauth/token", { form: true, body: { grant_type: "authorization_code", code, code_verifier: "wrong" }, headers: { authorization: basic } });
    expect(wrongVerifier.status).toBe(400);
  });

  it("lets the owner deny a request", async () => {
    await login();
    const reg = await call("POST", "/api/oauth/register", { body: { redirect_uris: ["https://a.example/cb"], token_endpoint_auth_method: "none" } });
    const auth = await call("GET", `/api/oauth/authorize?response_type=code&client_id=${reg.data.client_id}&code_challenge=abc&code_challenge_method=S256&state=s`);
    const id = new URL(String(auth.headers.location)).searchParams.get("request");
    const info = await call("GET", `/api/oauth/request?id=${id}`);
    expect(info.data).toEqual({ clientName: "Unnamed client", redirectHost: "a.example" });
    const decision = await call("POST", "/api/oauth/decision", { body: { id, approve: false } });
    const back = new URL(decision.data.redirect);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("code")).toBeNull();
  });

  it("refreshes without rotating, and stops working once revoked", async () => {
    await login();
    const client = await connectClient();
    // The access token expires (the memory store keeps real-time TTLs, so drop it by hand).
    await ctx.store.del(`h:at:${sha256(client.access_token)}`);
    expect((await rpc(client.access_token, "ping")).status).toBe(401);
    const refreshed = await call("POST", "/api/oauth/token", { form: true, body: { grant_type: "refresh_token", refresh_token: client.refresh_token, client_id: client.clientId } });
    expect(refreshed.data.refresh_token).toBe(client.refresh_token);
    expect((await rpc(refreshed.data.access_token, "ping")).status).toBe(200);

    const state = await call("GET", "/api/admin/state");
    expect(state.data.grants).toHaveLength(1);
    expect(state.data.grants[0]).toMatchObject({ clientName: "Gemini", redirectHost: "oauth-redirect.googleusercontent.com" });
    await call("DELETE", `/api/admin/grants/${state.data.grants[0].id}`, { body: {} });
    expect((await rpc(refreshed.data.access_token, "ping")).status).toBe(401);
    const after = await call("POST", "/api/oauth/token", { form: true, body: { grant_type: "refresh_token", refresh_token: client.refresh_token, client_id: client.clientId } });
    expect(after.status).toBe(400);
  });
});

describe("MCP tools", () => {
  it("speaks the protocol", async () => {
    await login();
    const { access_token: t } = await connectClient();
    const init = await rpc(t, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Gemini", version: "1" } });
    expect(init.data.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "oura-health" } });
    expect((await rpc(t, "initialize", { protocolVersion: "1999-01-01" })).data.result.protocolVersion).toBe("2025-11-25");
    expect((await rpc(t, "notifications/initialized", undefined, true)).status).toBe(202);
    expect((await rpc(t, "nope")).data.error.code).toBe(-32601);
    const list = await rpc(t, "tools/list");
    const names = list.data.result.tools.map((x: { name: string }) => x.name);
    expect(names).toContain("get_daily_summary");
    expect(names).not.toContain("get_profile"); // off by default
    expect(names).not.toContain("get_tags");
    for (const tool of list.data.result.tools) expect(tool.annotations.readOnlyHint).toBe(true);
  });

  it("returns compact data without time series and logs each call", async () => {
    await login();
    await connectOura();
    const { access_token: t } = await connectClient();
    const summary = await rpc(t, "tools/call", { name: "get_daily_summary", arguments: { start_date: "2026-01-05", end_date: "2026-01-10" } });
    expect(summary.data.result.isError).toBe(false);
    expect(JSON.parse(summary.data.result.content[0].text)[0]).toMatchObject({ day: "2026-01-10", sleep_score: 82, steps: 12000 });
    const sleep = await rpc(t, "tools/call", { name: "get_sleep_details", arguments: {} });
    const text = sleep.data.result.content[0].text as string;
    expect(text).not.toContain("movement_30_sec");
    expect(text).not.toContain('"hrv"');
    expect(JSON.parse(text).sleep_periods).toHaveLength(2);
    const activity = await rpc(t, "tools/call", { name: "get_activity", arguments: {} });
    expect(activity.data.result.content[0].text).not.toContain("class_5_min");

    const log = await call("GET", "/api/admin/log");
    expect(log.data.entries.map((e: { tool: string }) => e.tool)).toEqual(["get_activity", "get_sleep_details", "get_daily_summary"]);
    expect(log.data.entries[0]).toMatchObject({ client: "Gemini", ok: true });
  });

  it("enforces the sharing toggles and the master switch", async () => {
    await login();
    await connectOura();
    const { access_token: t } = await connectClient();
    await call("PUT", "/api/admin/sharing", { body: { sleep: false, readiness: false, profile: true } });
    const names = (await rpc(t, "tools/list")).data.result.tools.map((x: { name: string }) => x.name);
    expect(names).not.toContain("get_sleep_details");
    expect(names).not.toContain("get_readiness");
    expect(names).toContain("get_profile");

    const before = ouraCalls.length;
    const blocked = await rpc(t, "tools/call", { name: "get_sleep_details", arguments: {} });
    expect(blocked.data.result.isError).toBe(true);
    expect(ouraCalls.length).toBe(before); // nothing fetched from Oura

    // The combined summary only fetches what is still shared.
    const summary = await rpc(t, "tools/call", { name: "get_daily_summary", arguments: {} });
    const row = JSON.parse(summary.data.result.content[0].text)[0];
    expect(row).toMatchObject({ sleep_score: null, readiness_score: null, total_sleep_hours: null, activity_score: 91 });
    expect(ouraCalls.slice(before).map((c) => new URL(c.url).pathname.split("/").pop())).toEqual(["daily_activity"]);

    const profile = await rpc(t, "tools/call", { name: "get_profile", arguments: {} });
    expect(JSON.parse(profile.data.result.content[0].text)).toEqual({ age: 30, weight: 80 });

    await call("PUT", "/api/admin/mcp", { body: { enabled: false } });
    expect((await rpc(t, "tools/list")).data.result.tools).toEqual([]);
    const off = await rpc(t, "tools/call", { name: "get_activity", arguments: {} });
    expect(off.data.result.isError).toBe(true);
    const log = await call("GET", "/api/admin/log");
    expect(log.data.entries[0]).toMatchObject({ tool: "get_activity", ok: false });
  });

  it("reports bad input and a missing Oura connection as tool errors", async () => {
    await login();
    const { access_token: t } = await connectClient();
    const noOura = await rpc(t, "tools/call", { name: "get_activity", arguments: {} });
    expect(noOura.data.result.isError).toBe(true);
    expect(noOura.data.result.content[0].text).toContain("not connected");
    await connectOura();
    for (const args of [{ start_date: "yesterday" }, { start_date: "2026-01-10", end_date: "2026-01-01" }, { start_date: "2025-01-01", end_date: "2026-01-01" }]) {
      expect((await rpc(t, "tools/call", { name: "get_activity", arguments: args })).data.result.isError).toBe(true);
    }
  });
});
