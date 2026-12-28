import { getAgentByName, routeAgentRequest } from "agents";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { workspaceNameSchema, workspaceSlugSchema } from "../shared/model";
import { ACTOR_HEADER, encodeActor } from "./actor";
import {
  clearSessionCookie,
  createDemoCookie,
  createSessionCookie,
  isSameOrigin,
  isSecure,
  readDemo,
  readSession,
} from "./auth";
import { DEMO_ACTOR, DEMO_TTL_MS, demoMe } from "./demo";
import {
  bumpSessionVersion,
  getUser,
  WorkspaceQuotaError,
  listMemberships,
  resolveActor,
  upsertUser,
} from "./directory";
import { MAX_BODY_BYTES, clientIp, limited } from "./limits";
import { enabledProviders, loginRoutes } from "./login";
import { handleOAuth } from "./oauth";
import { createWorkspaceWithProject, ensureFirstWorkspace, isSlugTaken } from "./onboarding";
import { settings } from "./settings";

export { WorkspaceAgent } from "./workspace";

type AppEnv = { Bindings: Env; Variables: { userId: string } };

const api = new Hono<AppEnv>().basePath("/api");

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Dev login lets anyone sign in as anyone, so besides the flag it needs a loopback origin (or the
 * reserved `.test` TLD the tests use): a deployment can't turn it on by a stray variable.
 */
export function devLoginEnabled(env: Pick<Env, "DEV_LOGIN" | "PUBLIC_ORIGIN">): boolean {
  if (env.DEV_LOGIN !== "true") return false;
  try {
    const { hostname } = new URL(env.PUBLIC_ORIGIN);
    return LOOPBACK_HOSTS.has(hostname) || hostname.endsWith(".test");
  } catch {
    return false;
  }
}
const secret = (env: Env) => {
  if (!env.SESSION_SECRET) throw new Error("SESSION_SECRET is not set");
  return env.SESSION_SECRET;
};

const login = loginRoutes(secret);

api.use(
  "*",
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "Request too large" }, 413),
  }),
);

// Cookie-authenticated writes must come from our own pages.
api.use("*", async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && !isSameOrigin(c.req.raw))
    return c.json({ error: "cross-origin request" }, 403);
  await next();
});

/** Which sign-in options the login page should offer. Public. */
api.get("/auth/providers", (c) =>
  c.json({ ...enabledProviders(c.env), devLogin: devLoginEnabled(c.env) }),
);

/** Dev-only login (local development and tests): creates (or reuses) a user by name. */
api.post("/dev-login", async (c) => {
  if (!devLoginEnabled(c.env)) return c.json({ error: "dev login disabled" }, 404);
  const tooMany = await limited(c.env.AUTH_LIMITER, clientIp(c.req.raw));
  if (tooMany) return tooMany;
  const body = z
    .object({ name: z.string().trim().min(1).max(60) })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "name required" }, 400);
  const user = await upsertUser(c.env.DIRECTORY, {
    provider: "dev",
    subject: body.data.name.toLowerCase(),
    name: body.data.name,
    avatarUrl: null,
  });
  await ensureFirstWorkspace(c.env, user, body.data.name);
  c.header("Set-Cookie", await createSessionCookie(secret(c.env), user, isSecure(c.req.raw)));
  return c.json({ user: { id: user.id, name: user.name, avatarUrl: user.avatarUrl } });
});

/** Signs the user out everywhere: every session cookie they hold stops working. */
api.post("/logout", async (c) => {
  c.header("Set-Cookie", clearSessionCookie(isSecure(c.req.raw)));
  const userId = await readSession(secret(c.env), c.req.raw, c.env.DIRECTORY);
  if (!userId) return c.json({ ok: true });
  await bumpSessionVersion(c.env.DIRECTORY, userId);
  // Open sockets were authorized at connect time: make them reconnect, which now fails.
  const memberships = await listMemberships(c.env.DIRECTORY, userId);
  // Best effort: the sessions already ended above, so one unreachable workspace mustn't fail logout.
  const closed = await Promise.allSettled(
    memberships.map(async (m) =>
      (await getAgentByName(c.env.Workspace, m.workspaceId)).reauthorize(userId),
    ),
  );
  for (const r of closed)
    if (r.status === "rejected") console.error("logout: closing sockets failed", r.reason);
  return c.json({ ok: true });
});

/** Starts a demo: a private workspace full of sample issues, for a visitor with no account. */
api.post("/demo", async (c) => {
  const current = await readDemo(secret(c.env), c.req.raw);
  if (current) return c.json(demoMe(current));
  const tooMany = await limited(c.env.DEMO_LIMITER, clientIp(c.req.raw));
  if (tooMany) return tooMany;
  // Not in the directory: the signed cookie alone says whose it is, and both expire together.
  const workspaceId = `demo-${crypto.randomUUID()}`;
  const expiresAt = Date.now() + DEMO_TTL_MS;
  await (await getAgentByName(c.env.Workspace, workspaceId)).startDemo(expiresAt);
  const cookie = await createDemoCookie(
    secret(c.env),
    { workspaceId, expiresAt },
    isSecure(c.req.raw),
  );
  c.header("Set-Cookie", cookie);
  return c.json(demoMe(workspaceId));
});

api.use("*", async (c, next) => {
  const userId = await readSession(secret(c.env), c.req.raw, c.env.DIRECTORY);
  if (!userId) {
    // A demo visitor has no account: /me is the only thing here they may ask.
    const demo = c.req.path === "/api/me" ? await readDemo(secret(c.env), c.req.raw) : null;
    return demo ? c.json(demoMe(demo)) : c.json({ error: "unauthenticated" }, 401);
  }
  const tooMany = await limited(c.env.API_LIMITER, `user:${userId}`);
  if (tooMany) return tooMany;
  c.set("userId", userId);
  await next();
});

api.get("/me", async (c) => {
  const user = await getUser(c.env.DIRECTORY, c.var.userId);
  if (!user) return c.json({ error: "unauthenticated" }, 401);
  return c.json({
    user,
    workspaces: await listMemberships(c.env.DIRECTORY, user.id),
    devLogin: devLoginEnabled(c.env),
  });
});

/** Whether a workspace URL is free, for the create form to say so while typing. */
api.get("/workspaces/available", async (c) => {
  const slug = workspaceSlugSchema.safeParse(c.req.query("slug"));
  if (!slug.success) return c.json({ error: slug.error.issues[0]?.message ?? "invalid" }, 400);
  const taken = await c.env.DIRECTORY.prepare("SELECT 1 FROM workspaces WHERE slug = ?")
    .bind(slug.data)
    .first();
  return c.json({ available: !taken });
});

api.post("/workspaces", async (c) => {
  const body = z
    .object({
      name: workspaceNameSchema,
      slug: workspaceSlugSchema,
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? "invalid" }, 400);
  const tooMany = await limited(c.env.CREATE_LIMITER, `user:${c.var.userId}`);
  if (tooMany) return tooMany;
  try {
    return c.json(await createWorkspaceWithProject(c.env, c.var.userId, body.data));
  } catch (e) {
    if (e instanceof WorkspaceQuotaError) return c.json({ error: e.message }, 403);
    if (isSlugTaken(e)) return c.json({ error: "That URL is taken" }, 409);
    throw e;
  }
});

api.route("/", settings);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    const oauth = await handleOAuth(request, env, ctx, () => secret(env));
    if (oauth) return oauth;
    if (url.pathname.startsWith("/auth/")) {
      const tooMany = await limited(env.AUTH_LIMITER, clientIp(request));
      return tooMany ?? login.fetch(request, env, ctx);
    }
    if (url.pathname.startsWith("/api/")) return api.fetch(request, env, ctx);

    // Workspace Durable Objects: authenticate, check membership, forward the actor. Sockets only.
    const guard = async (req: Request, route: { className: string; name: string }) => {
      if (route.className !== "Workspace") return new Response("Not found", { status: 404 });
      // Exactly the workspace: the SDK routes `/sub/{class}/{name}` tails into nested facets (hidden
      // databases outside the workspace's caps).
      if (new URL(req.url).pathname !== `/agents/workspace/${route.name}`)
        return new Response("Not found", { status: 404 });
      // Cross-site WebSocket hijacking: the handshake carries cookies but no CORS check.
      if (!isSameOrigin(req)) return new Response("Forbidden", { status: 403 });
      const userId = await readSession(secret(env), req, env.DIRECTORY);
      const demo = userId ? null : await readDemo(secret(env), req);
      if (!userId && !demo) return new Response("Unauthorized", { status: 401 });
      const tooMany = await limited(env.API_LIMITER, userId ? `user:${userId}` : `demo:${demo}`);
      if (tooMany) return tooMany;
      const actor = userId
        ? await resolveActor(env.DIRECTORY, userId, route.name)
        : demo === route.name
          ? DEMO_ACTOR
          : null;
      if (!actor) return new Response("Forbidden", { status: 403 });
      const forwarded = new Request(req);
      // The SDK trusts its own internal headers (`x-cf-agents-subagent-url` routes a socket into a
      // facet without `onBeforeSubAgent`): never pass a client's copy through.
      const internal = [...forwarded.headers.keys()].filter(
        (k) => k.startsWith("x-cf-agents-") || k.startsWith("x-agents-"),
      );
      for (const k of internal) forwarded.headers.delete(k);
      forwarded.headers.set(ACTOR_HEADER, encodeActor(actor));
      return forwarded;
    };
    const routed = await routeAgentRequest(request, env, {
      onBeforeConnect: guard,
      // The app talks to workspaces over WebSocket only; plain HTTP would reach the SDK's handlers.
      onBeforeRequest: () => new Response("Not found", { status: 404 }),
    });
    return routed ?? new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
