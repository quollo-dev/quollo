import { Hono } from "hono";
import {
  b64url,
  cookieName,
  cookieValue,
  createSessionCookie,
  isSecure,
  randomToken,
  setCookie,
} from "./auth";
import { upsertUser } from "./directory";
import { ensureFirstWorkspace } from "./onboarding";
import { publicOrigin } from "./oauth";

/**
 * Sign-in with GitHub or Google: the authorization code flow with PKCE. The provider only proves
 * who the user is; quollo keeps no provider tokens and mints its own session cookie.
 */

/** `handle` seeds the URL of the workspace a first sign-in creates. */
type Profile = { subject: string; name: string; handle: string; avatarUrl: string | null };

type Provider = {
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  credentials(env: Env): { id: string; secret: string } | null;
  profile(accessToken: string): Promise<Profile>;
};

const UA = { "user-agent": "quollo" };

const PROVIDERS = {
  github: {
    authorizeUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    scope: "read:user",
    credentials: (env) =>
      env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
        ? { id: env.GITHUB_CLIENT_ID, secret: env.GITHUB_CLIENT_SECRET }
        : null,
    async profile(token) {
      const res = await fetch("https://api.github.com/user", {
        headers: { ...UA, authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
      });
      if (!res.ok) throw new Error(`GitHub profile: ${res.status}`);
      const u = await res.json<{
        id: number;
        login: string;
        name: string | null;
        avatar_url: string | null;
      }>();
      return {
        subject: String(u.id),
        name: u.name || u.login,
        handle: u.login,
        avatarUrl: u.avatar_url,
      };
    },
  },
  google: {
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "openid profile",
    credentials: (env) =>
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET }
        : null,
    async profile(token) {
      const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { ...UA, authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`Google profile: ${res.status}`);
      const u = await res.json<{ sub: string; name?: string; picture?: string }>();
      const name = u.name || "Google user";
      return { subject: u.sub, name, handle: name, avatarUrl: u.picture ?? null };
    },
  },
} satisfies Record<string, Provider>;

type ProviderName = keyof typeof PROVIDERS;

const isProvider = (p: string): p is ProviderName => Object.hasOwn(PROVIDERS, p);

export function enabledProviders(env: Env): Record<ProviderName, boolean> {
  return {
    github: !!PROVIDERS.github.credentials(env),
    google: !!PROVIDERS.google.credentials(env),
  };
}

/** A same-origin path to return to after sign-in; anything else falls back to `/`. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/")) return "/";
  // Parse like a browser would: it drops tabs and newlines and reads `\` as `/`, so `/\t/evil.com`
  // and `/\evil.com` both mean `//evil.com`. Keep only what stays on our origin.
  const base = "https://quollo.invalid";
  let url: URL;
  try {
    url = new URL(next, base);
  } catch {
    return "/";
  }
  const path = url.pathname + url.search + url.hash;
  // `/.//evil.com` normalizes to the path `//evil.com`, which a browser reads as another host.
  if (url.origin !== base || path.startsWith("//")) return "/";
  return path;
}

/** One state cookie per provider, so two sign-ins started in parallel don't clobber each other. */
const stateCookie = (provider: string) => `quollo_login_${provider}`;
const STATE_TTL_S = 600;

async function s256(verifier: string): Promise<string> {
  return b64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
}

/** Registered with the provider, so it comes from config rather than the request's Host. */
const callbackUrl = (env: Env, provider: string) =>
  `${publicOrigin(env)}/auth/${provider}/callback`;

type LoginState = { state: string; verifier: string; next: string };

export function loginRoutes(secret: (env: Env) => string) {
  const app = new Hono<{ Bindings: Env }>().basePath("/auth");

  app.get("/:provider", async (c) => {
    const name = c.req.param("provider");
    if (!isProvider(name)) return c.text("Unknown sign-in provider", 404);
    const provider: Provider = PROVIDERS[name];
    const creds = provider.credentials(c.env);
    if (!creds) return c.text(`Sign-in with ${name} is not configured`, 404);

    const login: LoginState = {
      state: randomToken(),
      verifier: randomToken(),
      next: safeNext(c.req.query("next")),
    };
    const target = new URL(provider.authorizeUrl);
    target.search = new URLSearchParams({
      client_id: creds.id,
      redirect_uri: callbackUrl(c.env, name),
      response_type: "code",
      scope: provider.scope,
      state: login.state,
      code_challenge: await s256(login.verifier),
      code_challenge_method: "S256",
    }).toString();
    const value = encodeURIComponent(JSON.stringify(login));
    c.header("Set-Cookie", setCookie(stateCookie(name), value, STATE_TTL_S, isSecure(c.req.raw)));
    return c.redirect(target.toString(), 302);
  });

  app.get("/:provider/callback", async (c) => {
    const name = c.req.param("provider");
    if (!isProvider(name)) return c.text("Unknown sign-in provider", 404);
    const provider: Provider = PROVIDERS[name];
    const creds = provider.credentials(c.env);
    if (!creds) return c.text(`Sign-in with ${name} is not configured`, 404);

    const secure = isSecure(c.req.raw);
    // The state cookie is single use: clear it whatever happens next.
    c.header("Set-Cookie", setCookie(stateCookie(name), "", 0, secure));

    let login: LoginState | null = null;
    try {
      login = JSON.parse(
        decodeURIComponent(cookieValue(c.req.raw, cookieName(stateCookie(name), secure)) ?? ""),
      ) as LoginState;
    } catch {}
    const state = c.req.query("state");
    if (!login?.state || !state || state !== login.state)
      return c.text("Sign-in expired or was started in another browser. Please try again.", 400);
    if (c.req.query("error")) {
      // Back to the sign-in page, still headed where the user was going (e.g. an MCP consent page).
      const next = safeNext(login.next);
      // `pick` alone also shows sign-in: a bare `/` would be the landing page.
      return c.redirect(next === "/" ? "/?pick=true" : `/?next=${encodeURIComponent(next)}`, 302);
    }
    const code = c.req.query("code");
    if (!code) return c.text("Missing authorization code", 400);

    const tokenRes = await fetch(provider.tokenUrl, {
      method: "POST",
      headers: {
        ...UA,
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: callbackUrl(c.env, name),
        client_id: creds.id,
        client_secret: creds.secret,
        code_verifier: login.verifier,
      }),
    });
    const token = await tokenRes
      .json<{ access_token?: string }>()
      .catch(() => ({ access_token: undefined }));
    if (!tokenRes.ok || !token.access_token)
      return c.text("Sign-in failed. Please try again.", 502);

    let profile: Profile;
    try {
      profile = await provider.profile(token.access_token);
    } catch {
      return c.text("Sign-in failed. Please try again.", 502);
    }
    const { handle, ...fields } = profile;
    const user = await upsertUser(c.env.DIRECTORY, { provider: name, ...fields });
    // Someone signing up from an invite link is about to join a workspace: don't add another.
    if (!safeNext(login.next).startsWith("/invite/"))
      await ensureFirstWorkspace(c.env, user, handle);
    c.header("Set-Cookie", await createSessionCookie(secret(c.env), user, secure), {
      append: true,
    });
    return c.redirect(safeNext(login.next), 302);
  });

  return app;
}
