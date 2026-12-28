/**
 * Signed session cookie: `<userId>.<sessionVersion>.<expiresAtMs>.<hmac>`. Stateless apart from
 * the user's `session_version`: logout bumps it, which ends every session that user has open.
 */
const SESSION_COOKIE = "quollo_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** 256 random bits, safe in a URL. */
export const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

/**
 * Over https a cookie gets the `__Host-` prefix: the browser then insists on `Secure`, `Path=/` and
 * no `Domain`, so a sibling subdomain can neither set nor overwrite it. Plain http (local
 * development) keeps the bare name, since browsers differ on `Secure` cookies for http://localhost.
 */
export function cookieName(base: string, secure: boolean): string {
  return secure ? `__Host-${base}` : base;
}

export function isSecure(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}

export function cookieValue(request: Request, name: string): string | null {
  return (
    (request.headers.get("cookie") ?? "")
      .split(/;\s*/)
      .find((c) => c.startsWith(`${name}=`))
      ?.slice(name.length + 1) ?? null
  );
}

/** `Set-Cookie` value for a host-only, HttpOnly, SameSite=Lax cookie on `/`. */
export function setCookie(
  base: string,
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  return [
    `${cookieName(base, secure)}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
    secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return b64url(new Uint8Array(sig));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function createSessionCookie(
  secret: string,
  user: { id: string; sessionVersion: number },
  secure: boolean,
): Promise<string> {
  const expires = Date.now() + SESSION_TTL_MS;
  const payload = `${user.id}.${user.sessionVersion}.${expires}`;
  const value = `${payload}.${await hmac(secret, payload)}`;
  return setCookie(SESSION_COOKIE, value, SESSION_TTL_MS / 1000, secure);
}

export function clearSessionCookie(secure: boolean): string {
  return setCookie(SESSION_COOKIE, "", 0, secure);
}

/**
 * The user id from a valid, unexpired session cookie whose version is still the user's current
 * one (so not signed out since, and the account still exists); else null.
 */
export async function readSession(
  secret: string,
  request: Request,
  db: D1Database,
): Promise<string | null> {
  const raw = cookieValue(request, cookieName(SESSION_COOKIE, isSecure(request)));
  if (!raw) return null;
  const [userId, version, expires, sig, ...rest] = raw.split(".");
  if (!userId || !version || !expires || !sig || rest.length > 0) return null;
  const expiresAt = Number(expires);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return null;
  const expected = await hmac(secret, `${userId}.${version}.${expires}`);
  if (!timingSafeEqual(sig, expected)) return null;
  const row = await db
    .prepare("SELECT session_version AS v FROM users WHERE id = ?")
    .bind(userId)
    .first<{ v: number }>();
  return row && String(row.v) === version ? userId : null;
}

/**
 * Signed demo cookie: `demo.<workspaceId>.<expiresAtMs>.<hmac>`. It stands for no account, only
 * for the one demo workspace it names. The signed `demo.` prefix tells it apart from a session.
 */
const DEMO_COOKIE = "quollo_demo";
const DEMO_PREFIX = "demo";

export async function createDemoCookie(
  secret: string,
  demo: { workspaceId: string; expiresAt: number },
  secure: boolean,
): Promise<string> {
  const payload = `${DEMO_PREFIX}.${demo.workspaceId}.${demo.expiresAt}`;
  const maxAge = Math.max(0, Math.floor((demo.expiresAt - Date.now()) / 1000));
  return setCookie(DEMO_COOKIE, `${payload}.${await hmac(secret, payload)}`, maxAge, secure);
}

/** The demo workspace id from a valid, unexpired demo cookie; else null. */
export async function readDemo(secret: string, request: Request): Promise<string | null> {
  const raw = cookieValue(request, cookieName(DEMO_COOKIE, isSecure(request)));
  if (!raw) return null;
  const [prefix, workspaceId, expires, sig, ...rest] = raw.split(".");
  if (prefix !== DEMO_PREFIX || !workspaceId || !expires || !sig || rest.length > 0) return null;
  const expiresAt = Number(expires);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return null;
  const expected = await hmac(secret, `${prefix}.${workspaceId}.${expires}`);
  return timingSafeEqual(sig, expected) ? workspaceId : null;
}

/**
 * CSRF / cross-site WebSocket check for cookie-authenticated requests: refuses anything a browser
 * marks as coming from another origin (`Sec-Fetch-Site`, else `Origin`). Requests with neither
 * header aren't from a browser, so they can't ride on a victim's cookie.
 */
export function isSameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}
