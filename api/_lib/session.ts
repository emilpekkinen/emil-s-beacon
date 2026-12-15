import type { Ctx } from "./context.js";
import { safeEqual, sign } from "./crypto.js";
import { HttpError, parseCookies, type Req } from "./http.js";

const COOKIE = "health_session";
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

const cookieAttributes = (req: Req, maxAge: number) =>
  `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${req.baseUrl.startsWith("https://") ? "; Secure" : ""}`;

export const sessionCookie = (ctx: Ctx, req: Req): string => {
  const payload = Buffer.from(JSON.stringify({ exp: ctx.now() + MAX_AGE_SECONDS * 1000 })).toString("base64url");
  return `${COOKIE}=${payload}.${sign(ctx.secret, payload)}; ${cookieAttributes(req, MAX_AGE_SECONDS)}`;
};

export const clearSessionCookie = (req: Req): string => `${COOKIE}=; ${cookieAttributes(req, 0)}`;

export const isAdmin = (ctx: Ctx, req: Req): boolean => {
  const value = parseCookies(req.headers.cookie)[COOKIE];
  if (!value) return false;
  const [payload, signature] = value.split(".");
  if (!payload || !signature || !safeEqual(signature, sign(ctx.secret, payload))) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { exp: number };
    return typeof exp === "number" && exp > ctx.now();
  } catch {
    return false;
  }
};

/**
 * Guards admin endpoints: a valid session cookie, and for state-changing requests a
 * same-origin JSON request, so another site cannot act with the owner's cookie.
 */
export const requireAdmin = (ctx: Ctx, req: Req): void => {
  if (!isAdmin(ctx, req)) throw new HttpError(401, "Not signed in");
  if (req.method !== "GET") assertSameOrigin(req);
};

export const assertSameOrigin = (req: Req): void => {
  const origin = req.headers.origin;
  if (origin && origin !== req.baseUrl) throw new HttpError(403, "Cross-origin request refused");
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) {
    throw new HttpError(415, "Expected application/json");
  }
};
