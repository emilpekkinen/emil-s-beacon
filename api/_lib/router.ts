import { handleAdmin, handleOuraFlow, MCP_PATH } from "./admin.js";
import type { Ctx } from "./context.js";
import { empty, HttpError, json, type Req, type Res } from "./http.js";
import { handleMcp } from "./mcp.js";
import * as oauth from "./oauth.js";

const MCP_PATHS = [MCP_PATH, "/api/mcp"];
const PROTECTED_RESOURCE = "/.well-known/oauth-protected-resource";
const AUTH_SERVER_METADATA = ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"];

const route = async (ctx: Ctx, req: Req): Promise<Res> => {
  const path = req.path.length > 1 ? req.path.replace(/\/+$/, "") : req.path;

  if (MCP_PATHS.includes(path)) return handleMcp(ctx, req, path);

  if (path === PROTECTED_RESOURCE || path.startsWith(`${PROTECTED_RESOURCE}/`)) {
    const resourcePath = path.slice(PROTECTED_RESOURCE.length) || MCP_PATH;
    return MCP_PATHS.includes(resourcePath) ? oauth.protectedResourceMetadata(req, resourcePath) : json(404, { error: "Not found" });
  }
  if (AUTH_SERVER_METADATA.some((p) => path === p || path.startsWith(`${p}/`))) {
    return oauth.authorizationServerMetadata(req);
  }

  if (path.startsWith("/api/oauth/")) {
    const name = path.slice("/api/oauth/".length);
    if (req.method === "OPTIONS") return empty(204, oauth.CORS);
    if (name === "authorize" && req.method === "GET") return oauth.authorize(ctx, req);
    if (name === "register" && req.method === "POST") return oauth.register(ctx, req);
    if (name === "token" && req.method === "POST") return oauth.token(ctx, req);
    if (name === "revoke" && req.method === "POST") return oauth.revoke(ctx, req);
    if (name === "request" && req.method === "GET") return oauth.authorizationRequestInfo(ctx, req);
    if (name === "decision" && req.method === "POST") return oauth.authorizationDecision(ctx, req);
    return json(404, { error: "Not found" });
  }

  if (path.startsWith("/api/admin/")) return handleAdmin(ctx, req, path.slice("/api/admin/".length));
  if (path.startsWith("/api/oura/")) return handleOuraFlow(ctx, req, path.slice("/api/oura/".length));

  return json(404, { error: "Not found" });
};

/** Single entry point for every backend request. `getCtx` may throw a 503 when unconfigured. */
export const handle = async (getCtx: () => Ctx, req: Req): Promise<Res> => {
  let res: Res;
  try {
    res = await route(getCtx(), req);
  } catch (error) {
    if (error instanceof HttpError) {
      res = json(error.status, { error: error.message });
    } else {
      console.error("Unhandled error", req.method, req.path, error);
      res = json(500, { error: "Something went wrong on the server." });
    }
  }
  // Nothing here should be indexed or cached.
  res.headers["x-robots-tag"] = "noindex, nofollow";
  res.headers["referrer-policy"] = "no-referrer";
  return res;
};
