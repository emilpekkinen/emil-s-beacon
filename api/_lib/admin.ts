/** Endpoints behind the owner's password: everything the health page needs. */
import { rateLimit, type Ctx } from "./context.js";
import { safeEqual } from "./crypto.js";
import { CATEGORIES, dailySummary, getSharing, resolveRange, updateSharing } from "./data.js";
import { bodyObject, empty, HttpError, json, redirect, str, type Req, type Res } from "./http.js";
import { isMcpEnabled, readLog, setMcpEnabled } from "./mcp.js";
import { listGrants, revokeGrant } from "./oauth.js";
import * as oura from "./oura.js";
import { assertSameOrigin, clearSessionCookie, isAdmin, requireAdmin, sessionCookie } from "./session.js";

export const MCP_PATH = "/mcp";

const state = async (ctx: Ctx, req: Req) => {
  const [connection, sharing, mcpEnabled, grants] = await Promise.all([
    oura.connectionStatus(ctx),
    getSharing(ctx),
    isMcpEnabled(ctx),
    listGrants(ctx),
  ]);
  return {
    oura: { ...connection, redirectUri: oura.redirectUri(req) },
    categories: CATEGORIES.map(({ id, label, description }) => ({ id, label, description, shared: sharing[id] })),
    mcp: { enabled: mcpEnabled, url: `${req.baseUrl}${MCP_PATH}` },
    grants,
  };
};

export const handleAdmin = async (ctx: Ctx, req: Req, route: string): Promise<Res> => {
  const is = (method: string, path: string) => req.method === method && route === path;

  if (is("GET", "session")) return json(200, { authenticated: isAdmin(ctx, req) });

  if (is("POST", "login")) {
    assertSameOrigin(req);
    if (!(await rateLimit(ctx, `login:${req.ip}`, 8, 900))) {
      return json(429, { error: "Too many attempts. Wait 15 minutes and try again." });
    }
    if (!safeEqual(str(bodyObject(req).password) ?? "", ctx.adminPassword)) {
      return json(401, { error: "Wrong password" });
    }
    return json(200, { authenticated: true }, { "set-cookie": sessionCookie(ctx, req) });
  }

  if (is("POST", "logout")) return json(200, { authenticated: false }, { "set-cookie": clearSessionCookie(req) });

  requireAdmin(ctx, req);
  const body = bodyObject(req);

  if (is("GET", "state")) return json(200, await state(ctx, req));

  if (is("PUT", "oura-credentials")) {
    const clientId = str(body.clientId)?.trim();
    const clientSecret = str(body.clientSecret)?.trim();
    if (!clientId || !clientSecret) throw new HttpError(400, "Both the client ID and the client secret are required");
    await oura.setCreds(ctx, { clientId, clientSecret });
    return json(200, await state(ctx, req));
  }
  if (is("DELETE", "oura-credentials")) {
    await oura.disconnect(ctx);
    await oura.clearCreds(ctx);
    return json(200, await state(ctx, req));
  }
  if (is("POST", "oura-disconnect")) {
    await oura.disconnect(ctx);
    return json(200, await state(ctx, req));
  }

  if (is("PUT", "sharing")) {
    await updateSharing(ctx, body);
    return json(200, await state(ctx, req));
  }
  if (is("PUT", "mcp")) {
    if (typeof body.enabled !== "boolean") throw new HttpError(400, "enabled must be true or false");
    await setMcpEnabled(ctx, body.enabled);
    return json(200, await state(ctx, req));
  }
  if (req.method === "DELETE" && route.startsWith("grants/")) {
    await revokeGrant(ctx, route.slice("grants/".length));
    return json(200, await state(ctx, req));
  }

  if (is("GET", "log")) return json(200, { entries: await readLog(ctx) });

  if (is("GET", "dashboard")) {
    const days = Math.min(90, Math.max(7, Number(req.query.get("days")) || 14));
    try {
      const range = resolveRange(ctx, {}, days);
      return json(200, { days: await dailySummary(ctx, range, { sleep: true, readiness: true, activity: true }) });
    } catch (error) {
      if (error instanceof oura.OuraError) return json(502, { error: error.message });
      throw error;
    }
  }

  return json(404, { error: "Not found" });
};

/** Oura's consent flow, started and finished in the owner's browser. */
export const handleOuraFlow = async (ctx: Ctx, req: Req, route: string): Promise<Res> => {
  if (req.method !== "GET") return empty(405, { allow: "GET" });
  if (!isAdmin(ctx, req)) return redirect(`${req.baseUrl}/health`);

  if (route === "connect") return redirect(await oura.beginConnect(ctx, req));

  if (route === "callback") {
    const back = (params: Record<string, string>) => redirect(`${req.baseUrl}/health?${new URLSearchParams(params)}`);
    const code = req.query.get("code");
    const flowState = req.query.get("state");
    if (!code || !flowState) {
      const denied = req.query.get("error") === "access_denied";
      return back({ oura_error: denied ? "You declined access on Oura's side." : "Oura did not return an authorization code." });
    }
    try {
      await oura.completeConnect(ctx, req, code, flowState);
      return back({ oura: "connected" });
    } catch (error) {
      if (error instanceof oura.OuraError) return back({ oura_error: error.message });
      throw error;
    }
  }
  return json(404, { error: "Not found" });
};
