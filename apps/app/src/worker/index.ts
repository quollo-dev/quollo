import { routeAgentRequest } from "agents";
import { Hono } from "hono";
import { z } from "zod";
import { ACTOR_HEADER, encodeActor } from "./actor";
import { clearSessionCookie, createSessionCookie, readSession } from "./auth";
import { createWorkspace, getUser, listMemberships, resolveActor, upsertUser } from "./directory";
import { handleMcp } from "./mcp";

export { WorkspaceDO } from "./workspace";

type AppEnv = { Bindings: Env; Variables: { userId: string } };

const api = new Hono<AppEnv>().basePath("/api");

const devLoginEnabled = (env: Env) => env.DEV_LOGIN === "true";
const secret = (env: Env) => {
  if (!env.SESSION_SECRET) throw new Error("SESSION_SECRET is not set");
  return env.SESSION_SECRET;
};

/** Dev-only login: creates (or reuses) a user by name. Replaced by GitHub/Google OAuth in the next milestone. */
api.post("/dev-login", async (c) => {
  if (!devLoginEnabled(c.env)) return c.json({ error: "dev login disabled" }, 404);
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
  const secure = new URL(c.req.url).protocol === "https:";
  c.header("Set-Cookie", await createSessionCookie(secret(c.env), user.id, secure));
  return c.json({ user });
});

api.post("/logout", (c) => {
  c.header("Set-Cookie", clearSessionCookie());
  return c.json({ ok: true });
});

api.use("*", async (c, next) => {
  const userId = await readSession(secret(c.env), c.req.raw);
  if (!userId) return c.json({ error: "unauthenticated" }, 401);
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

api.post("/workspaces", async (c) => {
  const body = z
    .object({
      name: z.string().trim().min(1).max(80),
      slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}$/, "lowercase letters, digits and dashes"),
    })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? "invalid" }, 400);
  try {
    return c.json(await createWorkspace(c.env.DIRECTORY, c.var.userId, body.data));
  } catch (e) {
    if (String(e).includes("UNIQUE")) return c.json({ error: "That slug is taken" }, 409);
    throw e;
  }
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      // Scaffold auth: a static dev bearer token acting as the dev user named by MCP_DEV_USER (default "dev").
      const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
      if (!env.MCP_DEV_TOKEN || token !== env.MCP_DEV_TOKEN) {
        return new Response("Unauthorized", {
          status: 401,
          headers: { "WWW-Authenticate": "Bearer" },
        });
      }
      const devName = env.MCP_DEV_USER || "dev";
      const user = await upsertUser(env.DIRECTORY, {
        provider: "dev",
        subject: devName.toLowerCase(),
        name: devName,
        avatarUrl: null,
      });
      return handleMcp(request, env, ctx, user.id);
    }

    if (url.pathname.startsWith("/api/")) return api.fetch(request, env, ctx);

    // Workspace Durable Objects: authenticate, check membership, forward the actor.
    const guard = async (req: Request, route: { className: string; name: string }) => {
      if (route.className !== "Workspace") return new Response("Not found", { status: 404 });
      const userId = await readSession(secret(env), req);
      if (!userId) return new Response("Unauthorized", { status: 401 });
      const actor = await resolveActor(env.DIRECTORY, userId, route.name);
      if (!actor) return new Response("Forbidden", { status: 403 });
      const forwarded = new Request(req);
      forwarded.headers.set(ACTOR_HEADER, encodeActor(actor));
      return forwarded;
    };
    const routed = await routeAgentRequest(request, env, {
      onBeforeConnect: guard,
      onBeforeRequest: guard,
    });
    return routed ?? new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
