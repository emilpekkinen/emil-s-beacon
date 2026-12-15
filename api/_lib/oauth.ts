/**
 * A small OAuth 2.1 authorization server for the MCP endpoint: discovery metadata,
 * dynamic client registration, authorization code + PKCE, and refresh tokens.
 * The only "user" is the site owner, who approves each AI client on the health page.
 */
import { getJson, rateLimit, setJson, type Ctx } from "./context.js";
import { pkceChallenge, randomId, safeEqual, sha256 } from "./crypto.js";
import { bodyObject, empty, json, redirect, str, text, type Req, type Res } from "./http.js";
import { requireAdmin } from "./session.js";

export const SCOPE = "health:read";
const ACCESS_TTL = 60 * 60;
const REFRESH_TTL = 90 * 24 * 60 * 60;
const UNUSED_CLIENT_TTL = 30 * 24 * 60 * 60;
const GRANTS_KEY = "h:grants";

interface Client {
  id: string;
  name: string;
  redirectUris: string[];
  secretHash: string | null;
  createdAt: number;
}
interface AuthRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  challenge: string;
}
type AuthCode = AuthRequest;
export interface Grant {
  id: string;
  clientId: string;
  clientName: string;
  redirectHost: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "access-control-expose-headers": "www-authenticate",
};

const oauthError = (status: number, error: string, description: string, headers: Record<string, string> = {}): Res =>
  json(status, { error, error_description: description }, { ...CORS, ...headers });

// ── Discovery ─────────────────────────────────────────────────────────────

export const authorizationServerMetadata = (req: Req): Res =>
  json(200, {
    issuer: req.baseUrl,
    authorization_endpoint: `${req.baseUrl}/api/oauth/authorize`,
    token_endpoint: `${req.baseUrl}/api/oauth/token`,
    registration_endpoint: `${req.baseUrl}/api/oauth/register`,
    revocation_endpoint: `${req.baseUrl}/api/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [SCOPE],
  }, CORS);

export const protectedResourceMetadata = (req: Req, resourcePath: string): Res =>
  json(200, {
    resource: `${req.baseUrl}${resourcePath}`,
    authorization_servers: [req.baseUrl],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Oura health data",
  }, CORS);

// ── Dynamic client registration (RFC 7591) ────────────────────────────────

const validRedirectUri = (value: unknown): value is string => {
  if (typeof value !== "string" || value.length > 500) return false;
  try {
    const url = new URL(value);
    if (url.hash) return false;
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    // Native apps use private schemes; refuse the ones a browser would execute or read locally.
    return !["javascript:", "data:", "vbscript:", "file:", "blob:"].includes(url.protocol);
  } catch {
    return false;
  }
};

export const register = async (ctx: Ctx, req: Req): Promise<Res> => {
  if (!(await rateLimit(ctx, `register:${req.ip}`, 20, 3600))) {
    return oauthError(429, "too_many_requests", "Too many registrations. Try again later.");
  }
  const body = bodyObject(req);
  const redirectUris = body.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 20 || !redirectUris.every(validRedirectUri)) {
    return oauthError(400, "invalid_redirect_uri", "redirect_uris must be 1-20 https, loopback or app-scheme URLs.");
  }
  const authMethod = str(body.token_endpoint_auth_method) ?? "client_secret_basic";
  if (!["none", "client_secret_post", "client_secret_basic"].includes(authMethod)) {
    return oauthError(400, "invalid_client_metadata", "Unsupported token_endpoint_auth_method.");
  }
  const secret = authMethod === "none" ? null : randomId(32);
  const client: Client = {
    id: randomId(16),
    name: (str(body.client_name) ?? "Unnamed client").slice(0, 100),
    redirectUris: redirectUris as string[],
    secretHash: secret ? sha256(secret) : null,
    createdAt: ctx.now(),
  };
  await setJson(ctx.store, `h:client:${client.id}`, client, { ex: UNUSED_CLIENT_TTL });
  return json(201, {
    client_id: client.id,
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: Math.floor(client.createdAt / 1000),
    client_name: client.name,
    redirect_uris: client.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: authMethod,
    scope: SCOPE,
  }, CORS);
};

const getClient = (ctx: Ctx, id: string) => getJson<Client>(ctx.store, `h:client:${id}`);

// ── Authorization ─────────────────────────────────────────────────────────

/** Entry point the AI client sends the owner's browser to. */
export const authorize = async (ctx: Ctx, req: Req): Promise<Res> => {
  const q = req.query;
  const clientId = q.get("client_id");
  const redirectUri = q.get("redirect_uri");
  const client = clientId ? await getClient(ctx, clientId) : null;
  // Until the client and redirect URI are verified, errors must not be redirected anywhere.
  if (!client) return text(400, "Unknown client_id. The app needs to register again.");
  const target = redirectUri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : null);
  if (!target || !client.redirectUris.includes(target)) {
    return text(400, "redirect_uri does not match the registered client.");
  }

  const fail = (error: string, description: string) => {
    const url = new URL(target);
    url.searchParams.set("error", error);
    url.searchParams.set("error_description", description);
    if (q.get("state")) url.searchParams.set("state", q.get("state")!);
    return redirect(url.toString());
  };
  if (q.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
  const challenge = q.get("code_challenge");
  if (!challenge || (q.get("code_challenge_method") ?? "plain") !== "S256") {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
  }

  const id = randomId(24);
  const request: AuthRequest = { clientId: client.id, clientName: client.name, redirectUri: target, state: q.get("state"), challenge };
  await setJson(ctx.store, `h:authreq:${id}`, request, { ex: 600 });
  return redirect(`${req.baseUrl}/health/authorize?request=${id}`);
};

/** Details for the consent screen (owner only). */
export const authorizationRequestInfo = async (ctx: Ctx, req: Req): Promise<Res> => {
  requireAdmin(ctx, req);
  const request = await getJson<AuthRequest>(ctx.store, `h:authreq:${req.query.get("id") ?? ""}`);
  if (!request) return json(404, { error: "This connection request expired. Start again from the AI app." });
  return json(200, { clientName: request.clientName, redirectHost: new URL(request.redirectUri).host });
};

/** The owner's approve/deny decision; returns where to send the browser next. */
export const authorizationDecision = async (ctx: Ctx, req: Req): Promise<Res> => {
  requireAdmin(ctx, req);
  const body = bodyObject(req);
  const key = `h:authreq:${str(body.id) ?? ""}`;
  const request = await getJson<AuthRequest>(ctx.store, key);
  if (!request) return json(404, { error: "This connection request expired. Start again from the AI app." });
  await ctx.store.del(key);

  const url = new URL(request.redirectUri);
  if (request.state) url.searchParams.set("state", request.state);
  url.searchParams.set("iss", req.baseUrl);
  if (body.approve === true) {
    const code = randomId(32);
    await setJson(ctx.store, `h:code:${sha256(code)}`, request satisfies AuthCode, { ex: 120 });
    url.searchParams.set("code", code);
  } else {
    url.searchParams.set("error", "access_denied");
  }
  return json(200, { redirect: url.toString() });
};

// ── Tokens ────────────────────────────────────────────────────────────────

const clientCredentials = (req: Req, body: Record<string, unknown>) => {
  const header = req.headers.authorization ?? "";
  if (header.toLowerCase().startsWith("basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i > 0) return { id: decodeURIComponent(decoded.slice(0, i)), secret: decodeURIComponent(decoded.slice(i + 1)) };
  }
  return { id: str(body.client_id), secret: str(body.client_secret) };
};

const issueAccessToken = async (ctx: Ctx, grantId: string): Promise<string> => {
  const token = randomId(32);
  await setJson(ctx.store, `h:at:${sha256(token)}`, { grantId }, { ex: ACCESS_TTL });
  return token;
};

export const token = async (ctx: Ctx, req: Req): Promise<Res> => {
  if (!(await rateLimit(ctx, `token:${req.ip}`, 120, 60))) {
    return oauthError(429, "too_many_requests", "Too many token requests.");
  }
  const body = bodyObject(req);
  const credentials = clientCredentials(req, body);
  const client = credentials.id ? await getClient(ctx, credentials.id) : null;
  if (!client) return oauthError(401, "invalid_client", "Unknown client.");
  if (client.secretHash && !(credentials.secret && safeEqual(sha256(credentials.secret), client.secretHash))) {
    return oauthError(401, "invalid_client", "Client authentication failed.");
  }

  const grantType = str(body.grant_type);
  if (grantType === "authorization_code") {
    const codeKey = `h:code:${sha256(str(body.code) ?? "")}`;
    const code = await getJson<AuthCode>(ctx.store, codeKey);
    await ctx.store.del(codeKey); // single use
    const verifier = str(body.code_verifier);
    if (
      !code || code.clientId !== client.id || !verifier || !safeEqual(pkceChallenge(verifier), code.challenge) ||
      (str(body.redirect_uri) !== undefined && body.redirect_uri !== code.redirectUri)
    ) {
      return oauthError(400, "invalid_grant", "The authorization code is invalid or expired.");
    }

    // A client that connects again replaces its earlier connection.
    for (const existing of await listGrants(ctx)) {
      if (existing.clientId === client.id) await revokeGrant(ctx, existing.id);
    }
    const grant: Grant = {
      id: randomId(16),
      clientId: client.id,
      clientName: client.name,
      redirectHost: new URL(code.redirectUri).host,
      createdAt: ctx.now(),
      lastUsedAt: null,
    };
    await setJson(ctx.store, `h:grant:${grant.id}`, grant);
    await ctx.store.sadd(GRANTS_KEY, grant.id);
    await setJson(ctx.store, `h:client:${client.id}`, client); // in use: no longer expires
    const refresh = randomId(32);
    await setJson(ctx.store, `h:rt:${sha256(refresh)}`, { grantId: grant.id, clientId: client.id }, { ex: REFRESH_TTL });
    return json(200, {
      access_token: await issueAccessToken(ctx, grant.id),
      token_type: "Bearer",
      expires_in: ACCESS_TTL,
      refresh_token: refresh,
      scope: SCOPE,
    }, CORS);
  }

  if (grantType === "refresh_token") {
    const refresh = str(body.refresh_token) ?? "";
    const key = `h:rt:${sha256(refresh)}`;
    const record = await getJson<{ grantId: string; clientId: string }>(ctx.store, key);
    if (!record || record.clientId !== client.id || !(await getJson<Grant>(ctx.store, `h:grant:${record.grantId}`))) {
      return oauthError(400, "invalid_grant", "The refresh token is invalid, expired or was revoked.");
    }
    // The refresh token is kept as is and its lifetime extended, so a lost response
    // never strands the client (Gemini asks servers not to rotate).
    await ctx.store.expire(key, REFRESH_TTL);
    return json(200, {
      access_token: await issueAccessToken(ctx, record.grantId),
      token_type: "Bearer",
      expires_in: ACCESS_TTL,
      refresh_token: refresh,
      scope: SCOPE,
    }, CORS);
  }

  return oauthError(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
};

/** RFC 7009: the client disconnects itself. Always answers 200. */
export const revoke = async (ctx: Ctx, req: Req): Promise<Res> => {
  const value = str(bodyObject(req).token);
  if (value) {
    const hash = sha256(value);
    const refresh = await getJson<{ grantId: string }>(ctx.store, `h:rt:${hash}`);
    if (refresh) await revokeGrant(ctx, refresh.grantId);
    await ctx.store.del(`h:at:${hash}`, `h:rt:${hash}`);
  }
  return empty(200, CORS);
};

// ── Grants (connected AI clients) ─────────────────────────────────────────

export const listGrants = async (ctx: Ctx): Promise<Grant[]> => {
  const ids = await ctx.store.smembers(GRANTS_KEY);
  const grants = await Promise.all(ids.map((id) => getJson<Grant>(ctx.store, `h:grant:${id}`)));
  return grants.filter((g): g is Grant => g !== null).sort((a, b) => b.createdAt - a.createdAt);
};

/** Removes a connection. Its tokens stop working because every request re-checks the grant. */
export const revokeGrant = async (ctx: Ctx, id: string): Promise<void> => {
  await ctx.store.del(`h:grant:${id}`);
  await ctx.store.srem(GRANTS_KEY, id);
};

/** Resolves a bearer token to its grant, or null. */
export const authenticate = async (ctx: Ctx, req: Req): Promise<Grant | null> => {
  const header = req.headers.authorization ?? "";
  if (!header.toLowerCase().startsWith("bearer ")) return null;
  const record = await getJson<{ grantId: string }>(ctx.store, `h:at:${sha256(header.slice(7).trim())}`);
  if (!record) return null;
  const grant = await getJson<Grant>(ctx.store, `h:grant:${record.grantId}`);
  if (!grant) return null;
  if (!grant.lastUsedAt || ctx.now() - grant.lastUsedAt > 60_000) {
    await setJson(ctx.store, `h:grant:${grant.id}`, { ...grant, lastUsedAt: ctx.now() });
  }
  return grant;
};

export const unauthorized = (req: Req, resourcePath: string): Res => {
  const metadata = `${req.baseUrl}/.well-known/oauth-protected-resource${resourcePath}`;
  return oauthError(401, "invalid_token", "Sign in to access this MCP server.", {
    "www-authenticate": `Bearer resource_metadata="${metadata}", scope="${SCOPE}"`,
  });
};

