import { type Ctx } from "./context.js";
import { decrypt, encrypt, randomId, pkceChallenge } from "./crypto.js";
import { HttpError, type Req } from "./http.js";

const AUTHORIZE_URL = "https://cloud.ouraring.com/oauth/authorize";
const TOKEN_URL = "https://api.ouraring.com/oauth/token";
const REVOKE_URL = "https://api.ouraring.com/oauth/revoke";
const API_BASE = "https://api.ouraring.com/v2/usercollection";
// Oura rejects requests without a User-Agent.
const USER_AGENT = "pekkinen-health/1.0";

const CREDS_KEY = "h:oura:creds";
const TOKENS_KEY = "h:oura:tokens";
const LOCK_KEY = "h:oura:refresh-lock";

interface OuraCreds {
  clientId: string;
  clientSecret: string;
}
interface OuraTokens {
  access: string;
  refresh: string;
  expiresAt: number;
  connectedAt: number;
}

/** A failure the caller can show to the owner or hand to the AI client as a tool error. */
export class OuraError extends Error {}

const readEncrypted = async <T>(ctx: Ctx, key: string): Promise<T | null> => {
  const raw = await ctx.store.get(key);
  const plain = raw ? decrypt(ctx.secret, raw) : null;
  return plain ? (JSON.parse(plain) as T) : null;
};
const writeEncrypted = (ctx: Ctx, key: string, value: unknown) =>
  ctx.store.set(key, encrypt(ctx.secret, JSON.stringify(value)));

export const redirectUri = (req: Req) => `${req.baseUrl}/api/oura/callback`;

export const getCreds = (ctx: Ctx) => readEncrypted<OuraCreds>(ctx, CREDS_KEY);
export const setCreds = (ctx: Ctx, creds: OuraCreds) => writeEncrypted(ctx, CREDS_KEY, creds);
export const clearCreds = (ctx: Ctx) => ctx.store.del(CREDS_KEY);

export const connectionStatus = async (ctx: Ctx) => {
  const [creds, tokens] = await Promise.all([getCreds(ctx), readEncrypted<OuraTokens>(ctx, TOKENS_KEY)]);
  return {
    hasCredentials: Boolean(creds),
    clientId: creds?.clientId ?? null,
    connected: Boolean(tokens),
    connectedAt: tokens?.connectedAt ?? null,
  };
};

/** Starts the Oura consent flow; returns the URL to send the owner to. */
export const beginConnect = async (ctx: Ctx, req: Req): Promise<string> => {
  const creds = await getCreds(ctx);
  if (!creds) throw new HttpError(400, "Add your Oura client ID and secret first");
  const state = randomId(24);
  const verifier = randomId(48);
  await ctx.store.set(`h:oura:state:${state}`, verifier, { ex: 600 });
  const params = new URLSearchParams({
    response_type: "code",
    client_id: creds.clientId,
    redirect_uri: redirectUri(req),
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
  });
  // No `scope` parameter: Oura then offers every scope the application has, and the
  // owner unticks what they do not want on Oura's consent screen.
  return `${AUTHORIZE_URL}?${params}`;
};

const tokenRequest = async (ctx: Ctx, creds: OuraCreds, body: Record<string, string>): Promise<OuraTokens> => {
  const response = await ctx.fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": USER_AGENT },
    body: new URLSearchParams({ ...body, client_id: creds.clientId, client_secret: creds.clientSecret }).toString(),
  });
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || typeof payload.access_token !== "string") {
    const reason = payload.error_description ?? payload.error ?? payload.detail ?? `HTTP ${response.status}`;
    throw new OuraError(`Oura refused the token request: ${String(reason)}`);
  }
  const expiresIn = typeof payload.expires_in === "number" ? payload.expires_in : 3600;
  return {
    access: payload.access_token,
    refresh: typeof payload.refresh_token === "string" ? payload.refresh_token : "",
    expiresAt: ctx.now() + expiresIn * 1000,
    connectedAt: ctx.now(),
  };
};

export const completeConnect = async (ctx: Ctx, req: Req, code: string, state: string): Promise<void> => {
  const verifier = await ctx.store.get(`h:oura:state:${state}`);
  if (!verifier) throw new OuraError("The Oura sign-in expired. Start the connection again.");
  await ctx.store.del(`h:oura:state:${state}`);
  const creds = await getCreds(ctx);
  if (!creds) throw new OuraError("Oura credentials are missing.");
  const tokens = await tokenRequest(ctx, creds, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(req),
    code_verifier: verifier,
  });
  await writeEncrypted(ctx, TOKENS_KEY, tokens);
};

export const disconnect = async (ctx: Ctx): Promise<void> => {
  const tokens = await readEncrypted<OuraTokens>(ctx, TOKENS_KEY);
  await ctx.store.del(TOKENS_KEY);
  if (tokens) {
    // Best effort: also invalidate the token on Oura's side.
    await ctx
      .fetch(`${REVOKE_URL}?access_token=${encodeURIComponent(tokens.access)}`, {
        method: "POST",
        headers: { "user-agent": USER_AGENT },
      })
      .catch(() => undefined);
  }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Returns a valid access token, refreshing when needed. Oura refresh tokens are
 * single-use, so a lock makes sure concurrent requests do not both spend the same one.
 */
const accessToken = async (ctx: Ctx, forceRefresh = false): Promise<string> => {
  for (let attempt = 0; attempt < 20; attempt++) {
    const tokens = await readEncrypted<OuraTokens>(ctx, TOKENS_KEY);
    if (!tokens) throw new OuraError("Oura is not connected. The owner needs to connect it on the health page.");
    if (!forceRefresh && tokens.expiresAt - ctx.now() > 60_000) return tokens.access;
    if (!tokens.refresh) throw new OuraError("The Oura connection expired. Reconnect it on the health page.");

    if (await ctx.store.set(LOCK_KEY, "1", { nx: true, ex: 20 })) {
      try {
        const creds = await getCreds(ctx);
        if (!creds) throw new OuraError("Oura credentials are missing.");
        const fresh = await tokenRequest(ctx, creds, { grant_type: "refresh_token", refresh_token: tokens.refresh });
        const next = { ...fresh, refresh: fresh.refresh || tokens.refresh, connectedAt: tokens.connectedAt };
        await writeEncrypted(ctx, TOKENS_KEY, next);
        return next.access;
      } finally {
        await ctx.store.del(LOCK_KEY);
      }
    }
    // Another request is refreshing; wait for it to store the new token.
    forceRefresh = false;
    await sleep(300);
  }
  throw new OuraError("Timed out refreshing the Oura connection. Try again.");
};

const MAX_PAGES = 10;

/** Fetches every page of an Oura collection. */
export const fetchCollection = async (
  ctx: Ctx,
  path: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>[]> => {
  const rows: Record<string, unknown>[] = [];
  let nextToken: string | undefined;
  let token = await accessToken(ctx);
  let retried = false;

  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams(params);
    if (nextToken) query.set("next_token", nextToken);
    const response = await ctx.fetch(`${API_BASE}/${path}?${query}`, {
      headers: { authorization: `Bearer ${token}`, "user-agent": USER_AGENT },
    });
    if (response.status === 401 && !retried) {
      retried = true;
      token = await accessToken(ctx, true);
      page--;
      continue;
    }
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const detail = typeof payload.detail === "string" ? payload.detail : `HTTP ${response.status}`;
      if (response.status === 403) {
        throw new OuraError(`Oura did not allow access to ${path} (${detail}). The permission may not have been granted when connecting.`);
      }
      if (response.status === 429) throw new OuraError("Oura rate limit reached. Try again in a few minutes.");
      throw new OuraError(`Oura request for ${path} failed: ${detail}`);
    }
    if (Array.isArray(payload.data)) rows.push(...(payload.data as Record<string, unknown>[]));
    else if (!("data" in payload)) rows.push(payload); // single-document endpoints such as personal_info
    nextToken = typeof payload.next_token === "string" ? payload.next_token : undefined;
    if (!nextToken) break;
  }
  return rows;
};

