import {
  AuthorizationError,
  CimdFetchError,
  type ConsentDescription,
  insufficientScope,
  OAuthAuthorizationServer,
  type OAuthHelpers,
  OAuthResourceServer,
} from "@cloudflare/workers-oauth-provider";
import type { ConnectedAgent } from "../shared/model";
import { readSession } from "./auth";
import { getUser } from "./directory";
import { capBody, clientIp, limited, tooLarge } from "./limits";
import { handleMcp } from "./mcp";

/**
 * MCP authorization, in this Worker: quollo is the OAuth authorization server MCP clients sign in
 * with, and `/mcp` is its one protected resource. Users sign in with their normal quollo session,
 * approve the client on a consent page, and the client's tokens then act as that user.
 */

export type McpProps = { userId: string };

export const MCP_SCOPE = "mcp";

/** Kept on each grant, for the settings page to name the client. */
type GrantMetadata = { clientName?: string };

/** Connected apps one user may have. Connecting another disconnects the oldest. */
export const MAX_GRANTS_PER_USER = 20;

type Grants = Pick<OAuthHelpers, "listUserGrants" | "revokeGrant">;

async function allGrants(oauth: Grants, userId: string) {
  const grants = [];
  let cursor: string | undefined;
  do {
    const listed = await oauth.listUserGrants(userId, { limit: 1000, cursor });
    grants.push(...listed.items);
    cursor = listed.cursor;
  } while (cursor);
  return grants;
}

/** The MCP clients connected as `userId`, newest first. */
export async function listAgents(env: Env, userId: string): Promise<ConnectedAgent[]> {
  const oauth = servers(env).authorization.getOAuthApi(env);
  const grants = await allGrants(oauth, userId);
  const agents = await Promise.all(
    grants.map(async (g) => {
      // Grants made before the name was kept on them: ask the client's registration, if any is left.
      const name =
        (g.metadata as GrantMetadata | null)?.clientName ??
        (await oauth.lookupClient(g.clientId).catch(() => null))?.clientName ??
        "Unknown app";
      return { id: g.id, name, connectedAt: g.createdAt * 1000 };
    }),
  );
  return agents.toSorted((a, b) => b.connectedAt - a.connectedAt);
}

/** Disconnects one of `userId`'s own MCP clients; another user's grant id does nothing. */
export async function revokeAgent(env: Env, userId: string, grantId: string): Promise<void> {
  await servers(env).authorization.getOAuthApi(env).revokeGrant(grantId, userId);
}

/**
 * Revokes `userId`'s oldest grants beyond `MAX_GRANTS_PER_USER`. Runs after a new grant is made,
 * so a consent that fails never costs an older app its connection.
 */
export async function trimGrants(oauth: Grants, userId: string): Promise<void> {
  const grants = await allGrants(oauth, userId);
  const excess = grants.length - MAX_GRANTS_PER_USER;
  if (excess <= 0) return;
  grants.sort((a, b) => a.createdAt - b.createdAt);
  for (const grant of grants.slice(0, excess)) await oauth.revokeGrant(grant.id, userId);
}

type Servers = {
  authorization: OAuthAuthorizationServer<Env>;
  mcp: OAuthResourceServer<Env, McpProps>;
};

let cached: { origin: string; servers: Servers } | null = null;

export function publicOrigin(env: Env): string {
  if (!env.PUBLIC_ORIGIN) throw new Error("PUBLIC_ORIGIN is not set");
  return env.PUBLIC_ORIGIN.replace(/\/+$/, "");
}

/** Built once per origin: the issuer and resource are fixed at construction, and they come from env. */
function servers(env: Env): Servers {
  const origin = publicOrigin(env);
  if (cached?.origin === origin) return cached.servers;
  const resource = `${origin}/mcp`;
  const authorization = new OAuthAuthorizationServer<Env>({
    issuer: origin,
    resources: [resource],
    scopesSupported: [MCP_SCOPE, "offline_access"],
    clientIdMetadataDocumentEnabled: true,
    // For MCP clients that don't support Client ID Metadata Documents yet.
    clientRegistrationEndpoint: "/oauth/register",
  });
  const mcp = new OAuthResourceServer<Env, McpProps>({
    resourceMetadata: { resource, authorization_servers: [origin] },
    requiredScopes: [MCP_SCOPE],
    validateToken: (e) => (res, token) => authorization.validateToken(res, token, e),
    handler: {
      async fetch(request, e, ctx) {
        // The library advertises requiredScopes but leaves enforcing them to us.
        if (!ctx.auth.scope.includes(MCP_SCOPE)) return insufficientScope(ctx.auth, [MCP_SCOPE]);
        const { userId } = ctx.props;
        // The account may have been removed since the token was issued.
        if (!(await getUser(e.DIRECTORY, userId)))
          return new Response("Unknown user", {
            status: 401,
            headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
          });
        return (
          tooLarge(request) ??
          (await limited(e.MCP_LIMITER, `user:${userId}`)) ??
          handleMcp(capBody(request), e, ctx, userId)
        );
      },
    },
  });
  cached = { origin, servers: { authorization, mcp } };
  return cached.servers;
}

/** Handles the OAuth and MCP paths; null for everything else. */
export async function handleOAuth(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  secret: () => string,
): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/") ||
    pathname.startsWith("/.well-known/oauth-protected-resource")
  )
    return servers(env).mcp.fetch(request, env, ctx);
  // Unauthenticated endpoints that write state (client registrations, consent handles).
  if (pathname === "/oauth/register" && request.method === "POST") {
    const tooMany = await limited(env.REGISTER_LIMITER, clientIp(request));
    if (tooMany) return tooMany;
  }
  if (pathname === "/authorize" && request.method === "POST") {
    const tooMany = await limited(env.AUTH_LIMITER, clientIp(request));
    if (tooMany) return tooMany;
  }
  if (pathname === "/authorize") {
    try {
      if (request.method === "GET") return await showConsent(request, env, secret());
      if (request.method === "POST") return await decideConsent(request, env, secret());
      return new Response("Method not allowed", { status: 405 });
    } catch (e) {
      return authorizeError(e);
    }
  }
  if (
    pathname.startsWith("/oauth/") ||
    pathname.startsWith("/.well-known/oauth-authorization-server")
  )
    return servers(env).authorization.fetch(request, env, ctx);
  return null;
}

async function showConsent(request: Request, env: Env, secret: string): Promise<Response> {
  const oauth = servers(env).authorization.getOAuthApi(env);
  const authRequest = await oauth.parseAuthRequest(request);
  const userId = await readSession(secret, request, env.DIRECTORY);
  const user = userId ? await getUser(env.DIRECTORY, userId) : null;
  if (!user) {
    const url = new URL(request.url);
    return Response.redirect(
      `${url.origin}/?next=${encodeURIComponent(url.pathname + url.search)}`,
      302,
    );
  }
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(consentPage(details, consent.handle, user), {
    headers: consent.headers,
  });
}

async function decideConsent(request: Request, env: Env, secret: string): Promise<Response> {
  const oauth = servers(env).authorization.getOAuthApi(env);
  const form = await request.formData().catch(() => null);
  if (!form) return page("Can't connect", "The form was incomplete.", 400);
  const handle = form.get("handle");
  if (typeof handle !== "string") return page("Can't connect", "The form was incomplete.", 400);
  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    denied.headers.set("Location", denied.redirectTo);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  // The session is checked again: the page may have been left open across a sign-out.
  const userId = await readSession(secret, request, env.DIRECTORY);
  if (!userId)
    return page("Signed out", "Sign in to quollo and start connecting again from your app.", 401);
  // Approve as the account the page named, not one signed in since in another tab.
  if (form.get("user") !== userId)
    return page("Account changed", "Start connecting again from your app.", 409);
  const approved = await oauth.approveConsent(request, handle);
  const { clientName } = await oauth.describeConsent(approved.request);
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId,
    metadata: { clientName } satisfies GrantMetadata,
    // A client that names no scope (allowed by OAuth) gets the one /mcp requires.
    scope: approved.request.scope.length > 0 ? approved.request.scope : [MCP_SCOPE],
    props: { userId } satisfies McpProps,
  });
  await trimGrants(oauth, userId);
  approved.headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

function authorizeError(e: unknown): Response {
  // Redirect back to the client only when the library validated its redirect URI.
  if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
  if (e instanceof AuthorizationError)
    return page(
      "Can't connect",
      `${e.description || e.code}. Start connecting again from your app.`,
      400,
    );
  if (e instanceof CimdFetchError)
    return page("Can't connect", "This app could not be verified.", 400);
  throw e;
}

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0f1011;
    color: #e6e6e8; font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; }
  main { width: min(380px, calc(100vw - 48px)); display: flex; flex-direction: column; gap: 16px; }
  .mark { width: 48px; height: 48px; margin: 0 auto; border-radius: 12px; background: #F5F3EF;
    padding: 4px; box-sizing: border-box; }
  h1 { margin: 0; font-size: 17px; font-weight: 600; text-align: center; }
  p { margin: 0; color: #9a9ba1; font-size: 13px; }
  .box { border: 1px solid #26272b; background: #16171a; border-radius: 8px; padding: 12px;
    display: flex; flex-direction: column; gap: 8px; }
  .warn { color: #f2c94c; }
  strong { color: #e6e6e8; font-weight: 500; }
  .actions { display: flex; gap: 8px; }
  button { flex: 1; height: 36px; border-radius: 6px; border: 1px solid #26272b; background: #1c1d21;
    color: #e6e6e8; font: inherit; cursor: pointer; }
  button.primary { background: #5e6ad2; border-color: #5e6ad2; color: #fff; }
  button:hover { filter: brightness(1.1); }
`;

function html(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · quollo</title><style>${STYLE}</style></head>
<body><main><img class="mark" src="/mark-light.svg" alt="quollo">${body}</main></body></html>`;
}

function page(title: string, message: string, status: number): Response {
  return new Response(
    html(title, `<h1>${escape(title)}</h1><p style="text-align:center">${escape(message)}</p>`),
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "frame-ancestors 'none'",
        "X-Frame-Options": "DENY",
      },
    },
  );
}

function consentPage(
  d: ConsentDescription,
  handle: string,
  user: { id: string; name: string },
): string {
  const name = escape(d.clientName);
  const origin = d.clientDomain
    ? `Published by <strong>${escape(d.clientDomain)}</strong>.`
    : "This app registered itself, so its name is not verified.";
  const loopback = d.redirectIsLoopback
    ? `<p class="warn">Access goes to an app on your computer. Continue only if you just started connecting from it.</p>`
    : "";
  return html(
    `Connect ${d.clientName}`,
    `<h1>Allow ${name} to use quollo as ${escape(user.name)}?</h1>
<div class="box">
  <p>${origin}</p>
  <p>Access will be sent to <strong>${escape(d.redirectHost)}</strong>.</p>
  ${loopback}
  <p>It can read and change everything you can, in every workspace you belong to, with your role.</p>
</div>
<form method="post" class="actions">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <input type="hidden" name="user" value="${escape(user.id)}">
  <button name="decision" value="deny">Deny</button>
  <button name="decision" value="approve" class="primary">Allow</button>
</form>`,
  );
}
