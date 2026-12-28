import { getAgentByName } from "agents";
import { type Context, Hono } from "hono";
import { z } from "zod";
import {
  type InvitePreview,
  LIMIT_HELP,
  ROLES,
  createInviteInput,
  workspaceNameSchema,
} from "../shared/model";
import {
  MAX_INVITES,
  acceptInvite,
  createInvite,
  deleteWorkspace,
  getInvite,
  listInvites,
  listMembers,
  removeMembership,
  renameWorkspace,
  resolveActor,
  revokeInvite,
  setRole,
} from "./directory";
import { listAgents, revokeAgent } from "./oauth";
import type { WorkspaceAgent } from "./workspace";

/**
 * What the settings page does outside a workspace's own database: members, invite links, the
 * workspace itself, and the user's connected agents. Mounted behind the session check.
 */

type SettingsEnv = { Bindings: Env; Variables: { userId: string } };
type C = Context<SettingsEnv>;

export const settings = new Hono<SettingsEnv>();

const json = async (c: C): Promise<unknown> => c.req.json().catch(() => ({}));
const invalid = (c: C, error: z.ZodError) =>
  c.json({ error: error.issues[0]?.message ?? "invalid" }, 400);

/** The caller's role in the workspace, or the response that refuses them. */
async function requireMember(c: C, workspaceId: string, admin: boolean) {
  const actor = await resolveActor(c.env.DIRECTORY, c.var.userId, workspaceId);
  // The same answer for a workspace that doesn't exist, so ids can't be probed.
  if (!actor) return { refused: c.json({ error: "Workspace not found" }, 404) };
  if (admin && actor.role !== "admin")
    return { refused: c.json({ error: "Only admins can do this" }, 403) };
  return { role: actor.role };
}

const NOTIFY_ATTEMPTS = 3;

/**
 * Tells the workspace about a change already made in the directory. Best effort: the directory
 * decides who gets in, and sockets it no longer allows expire within the hour regardless. Tried
 * again on failure, since nothing else would ever wipe a deleted workspace: `fn` must be safe to
 * repeat.
 */
async function notify(
  env: Env,
  workspaceId: string,
  fn: (stub: DurableObjectStub<WorkspaceAgent>) => Promise<unknown>,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      // A new stub each time: one that has thrown may stay broken.
      await fn(await getAgentByName(env.Workspace, workspaceId));
      return;
    } catch (e) {
      if (attempt < NOTIFY_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
        continue;
      }
      console.error("settings: updating the workspace failed", workspaceId, e);
      return;
    }
  }
}

/** Why a role change or removal changed nothing. */
async function unchanged(c: C, workspaceId: string, userId: string) {
  return (await resolveActor(c.env.DIRECTORY, userId, workspaceId))
    ? c.json({ error: "A workspace needs at least one admin. Make someone else admin first." }, 409)
    : c.json({ error: "They are no longer a member" }, 404);
}

settings.patch("/workspaces/:id", async (c) => {
  const id = c.req.param("id");
  const { refused } = await requireMember(c, id, true);
  if (refused) return refused;
  const body = z.object({ name: workspaceNameSchema }).safeParse(await json(c));
  if (!body.success) return invalid(c, body.error);
  await renameWorkspace(c.env.DIRECTORY, id, body.data.name);
  return c.json({ ok: true });
});

settings.delete("/workspaces/:id", async (c) => {
  const id = c.req.param("id");
  const { refused } = await requireMember(c, id, true);
  if (refused) return refused;
  // The directory first: from here on nobody can open it, so nothing recreates what gets wiped.
  await deleteWorkspace(c.env.DIRECTORY, id);
  await notify(c.env, id, (ws) => ws.deleteWorkspace());
  return c.json({ ok: true });
});

settings.get("/workspaces/:id/members", async (c) => {
  const id = c.req.param("id");
  const { refused, role } = await requireMember(c, id, false);
  if (refused) return refused;
  const [members, invites] = await Promise.all([
    listMembers(c.env.DIRECTORY, id),
    role === "admin" ? listInvites(c.env.DIRECTORY, id) : [],
  ]);
  return c.json({ members, invites });
});

settings.patch("/workspaces/:id/members/:userId", async (c) => {
  const { id, userId } = c.req.param();
  const { refused } = await requireMember(c, id, true);
  if (refused) return refused;
  const body = z.object({ role: z.enum(ROLES) }).safeParse(await json(c));
  if (!body.success) return invalid(c, body.error);
  if (!(await setRole(c.env.DIRECTORY, id, userId, body.data.role)))
    return unchanged(c, id, userId);
  // Their sockets keep the role they connected with: make them reconnect.
  await notify(c.env, id, (ws) => ws.reauthorize(userId));
  return c.json({ ok: true });
});

settings.delete("/workspaces/:id/members/:userId", async (c) => {
  const { id, userId } = c.req.param();
  const { refused } = await requireMember(c, id, true);
  if (refused) return refused;
  if (!(await removeMembership(c.env.DIRECTORY, id, userId))) return unchanged(c, id, userId);
  await notify(c.env, id, (ws) => ws.removeMember(userId));
  return c.json({ ok: true });
});

settings.post("/workspaces/:id/invites", async (c) => {
  const id = c.req.param("id");
  const { refused } = await requireMember(c, id, true);
  if (refused) return refused;
  const body = createInviteInput.safeParse(await json(c));
  if (!body.success) return invalid(c, body.error);
  const { role, hours } = body.data;
  const invite = await createInvite(c.env.DIRECTORY, id, role, hours * 60 * 60 * 1000);
  if (!invite)
    return c.json(
      { error: `A workspace can have ${MAX_INVITES} open links. Revoke one first. ${LIMIT_HELP}` },
      403,
    );
  return c.json(invite);
});

settings.delete("/workspaces/:id/invites/:token", async (c) => {
  const { id, token } = c.req.param();
  const { refused } = await requireMember(c, id, true);
  if (refused) return refused;
  await revokeInvite(c.env.DIRECTORY, id, token);
  return c.json({ ok: true });
});

const DEAD_LINK = "This invite link has expired or was revoked. Ask for a new one.";

/** What a link leads to, for the join page to show before joining. */
settings.get("/invites/:token", async (c) => {
  const invite = await getInvite(c.env.DIRECTORY, c.req.param("token"));
  if (!invite) return c.json({ error: DEAD_LINK }, 404);
  const already = await resolveActor(c.env.DIRECTORY, c.var.userId, invite.workspaceId);
  return c.json({
    name: invite.name,
    role: invite.role,
    memberOf: already ? invite.slug : null,
  } satisfies InvitePreview);
});

settings.post("/invites/:token", async (c) => {
  const joined = await acceptInvite(c.env.DIRECTORY, c.req.param("token"), c.var.userId);
  return joined ? c.json(joined) : c.json({ error: DEAD_LINK }, 404);
});

settings.get("/agents", async (c) => c.json({ agents: await listAgents(c.env, c.var.userId) }));

settings.delete("/agents/:id", async (c) => {
  // Each id is part of a storage key, which must stay within the caller's own grants.
  const id = c.req.param("id");
  if (!/^[\w-]{1,64}$/.test(id)) return c.json({ error: "Not found" }, 404);
  await revokeAgent(c.env, c.var.userId, id);
  return c.json({ ok: true });
});
