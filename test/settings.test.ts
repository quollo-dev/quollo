import { SELF, env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it, vi } from "vitest";
import {
  type Actor,
  CLOSE_REAUTHENTICATE,
  CLOSE_REVOKED,
  type ConnectedAgent,
  type Invite,
  type MemberWithRole,
  type Role,
} from "../src/shared/model";
import { MAX_INVITES, createWorkspace } from "../src/worker/directory";
import type { WorkspaceAgent } from "../src/worker/workspace";
import { ORIGIN, devLogin, mcpToken, uniqueName } from "./helpers";

type User = Awaited<ReturnType<typeof devLogin>>;

/** An /api call as `user`: its status and body. */
async function call<T = { error?: string }>(
  user: User,
  method: string,
  path: string,
  body?: unknown,
) {
  const res = await SELF.fetch(`${ORIGIN}/api${path}`, {
    method,
    headers: { cookie: user.cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json<T>() };
}

async function setup() {
  const owner = await devLogin(uniqueName("owner"));
  const ws = await createWorkspace(env.DIRECTORY, owner.userId, {
    slug: uniqueName("w"),
    name: "W",
  });
  const base = `/workspaces/${ws.workspaceId}`;
  const invite = async (role: Role = "user") =>
    (await call<Invite>(owner, "POST", `${base}/invites`, { role })).body;
  /** Someone who joined with a link. */
  const join = async (role: Role = "user") => {
    const user = await devLogin(uniqueName(role));
    const { token } = await invite(role);
    expect((await call(user, "POST", `/invites/${token}`)).status).toBe(200);
    return user;
  };
  const members = async () =>
    (await call<{ members: MemberWithRole[]; invites: Invite[] }>(owner, "GET", `${base}/members`))
      .body;
  const roleOf = async (user: User) =>
    (await members()).members.find((m) => m.id === user.userId)?.role;
  return { owner, ws, base, invite, join, members, roleOf };
}

/** Opens a workspace socket and waits until it is registered. */
async function connect(workspaceId: string, user: User) {
  const res = await SELF.fetch(`${ORIGIN}/agents/workspace/${workspaceId}`, {
    headers: { Upgrade: "websocket", cookie: user.cookie },
  });
  if (!res.webSocket) return { status: res.status, closed: Promise.resolve(0) };
  const socket = res.webSocket;
  const closed = new Promise<number>((resolve) =>
    socket.addEventListener("close", (e) => resolve(e.code)),
  );
  const ready = new Promise<void>((resolve) =>
    socket.addEventListener("message", (e) => {
      if ((JSON.parse(e.data as string) as { type: string }).type === "rpc") resolve();
    }),
  );
  socket.accept();
  socket.send(JSON.stringify({ type: "rpc", id: "1", method: "snapshot", args: [] }));
  await ready;
  return { status: res.status, closed };
}

describe("settings access", () => {
  it("keeps every admin route to admins", async () => {
    const { owner, base, join, invite, members } = await setup();
    const { token } = await invite();
    const user = await join("user");
    const readonly = await join("readonly");
    const stranger = await devLogin(uniqueName("stranger"));
    const routes: [string, string, unknown?][] = [
      ["PATCH", base, { name: "Taken" }],
      ["DELETE", base],
      ["PATCH", `${base}/members/${owner.userId}`, { role: "user" }],
      ["DELETE", `${base}/members/${owner.userId}`],
      ["POST", `${base}/invites`, { role: "admin" }],
      ["DELETE", `${base}/invites/${token}`],
    ];
    for (const [method, path, body] of routes) {
      for (const who of [user, readonly])
        expect((await call(who, method, path, body)).status, `${method} ${path}`).toBe(403);
      expect((await call(stranger, method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    expect((await call(stranger, "GET", `${base}/members`)).status).toBe(404);
    expect((await members()).invites.map((i) => i.token)).toContain(token);
  });

  it("shows members to everyone in the workspace, but links only to admins", async () => {
    const { base, join, members } = await setup();
    const user = await join("user");
    const seen = await call<{ members: MemberWithRole[]; invites: Invite[] }>(
      user,
      "GET",
      `${base}/members`,
    );
    expect(seen.body.members.map((m) => m.role)).toEqual(["admin", "user"]);
    expect(seen.body.invites).toEqual([]);
    expect((await members()).invites).toHaveLength(1);
  });
});

describe("invite links", () => {
  it("lets several people in, for 12 hours unless told otherwise", async () => {
    const { owner, ws, base, roleOf } = await setup();
    const { body: link } = await call<Invite>(owner, "POST", `${base}/invites`, {});
    expect(link.role).toBe("user");
    expect(Math.round((link.expiresAt - Date.now()) / 3_600_000)).toBe(12);
    for (const name of ["a", "b"]) {
      const user = await devLogin(uniqueName(name));
      const preview = await call(user, "GET", `/invites/${link.token}`);
      expect(preview.body).toEqual({ name: "W", role: "user", memberOf: null });
      const joined = await call(user, "POST", `/invites/${link.token}`);
      expect(joined.body).toMatchObject({ slug: ws.slug, role: "user" });
      expect(await roleOf(user)).toBe("user");
      const again = await call(user, "GET", `/invites/${link.token}`);
      expect(again.body).toMatchObject({ memberOf: ws.slug });
    }
  });

  it("refuses odd durations and roles", async () => {
    const { owner, base } = await setup();
    for (const body of [{ hours: 9999 }, { role: "owner" }])
      expect((await call(owner, "POST", `${base}/invites`, body)).status).toBe(400);
  });

  it("stops working once expired or revoked, and can't be used signed out", async () => {
    const { owner, base, invite, members } = await setup();
    const user = await devLogin(uniqueName("late"));
    const expired = await invite();
    await env.DIRECTORY.prepare("UPDATE invites SET expires_at = ? WHERE token = ?")
      .bind(Date.now() - 1, expired.token)
      .run();
    const revoked = await invite();
    expect((await call(owner, "DELETE", `${base}/invites/${revoked.token}`)).status).toBe(200);
    for (const { token } of [expired, revoked]) {
      expect((await call(user, "GET", `/invites/${token}`)).status).toBe(404);
      expect((await call(user, "POST", `/invites/${token}`)).status).toBe(404);
    }
    expect((await members()).invites).toEqual([]);
    const { token } = await invite();
    expect((await SELF.fetch(`${ORIGIN}/api/invites/${token}`)).status).toBe(401);
  });

  it("doesn't change the role of someone already in", async () => {
    const { owner, invite, roleOf } = await setup();
    const { token } = await invite("readonly");
    const again = await call(owner, "POST", `/invites/${token}`);
    expect(again.body).toMatchObject({ role: "admin" });
    expect(await roleOf(owner)).toBe("admin");
  });

  it("caps open links per workspace", async () => {
    const { owner, base, invite } = await setup();
    for (let i = 0; i < MAX_INVITES; i++) await invite();
    expect((await call(owner, "POST", `${base}/invites`, {})).status).toBe(403);
  });
});

describe("members", () => {
  it("changes a role and reconnects that member", async () => {
    const { owner, ws, base, join, roleOf } = await setup();
    const user = await join("user");
    const socket = await connect(ws.workspaceId, user);
    const res = await call(owner, "PATCH", `${base}/members/${user.userId}`, { role: "readonly" });
    expect(res.status).toBe(200);
    expect(await socket.closed).toBe(CLOSE_REAUTHENTICATE);
    expect(await roleOf(user)).toBe("readonly");
  });

  it("never leaves a workspace without an admin", async () => {
    const { owner, base, join, invite, members, roleOf } = await setup();
    const self = `${base}/members/${owner.userId}`;
    await invite();
    expect((await call(owner, "PATCH", self, { role: "user" })).status).toBe(409);
    expect((await call(owner, "DELETE", self)).status).toBe(409);
    // A refused removal cancels nothing.
    expect((await members()).invites).toHaveLength(1);

    const second = await join("admin");
    // Both step down at once: one of them stays.
    const both = await Promise.all([
      call(owner, "PATCH", self, { role: "user" }),
      call(second, "PATCH", `${base}/members/${second.userId}`, { role: "user" }),
    ]);
    expect(new Set(both.map((r) => r.status))).toEqual(new Set([200, 409]));
    expect(new Set([await roleOf(owner), await roleOf(second)])).toEqual(
      new Set(["admin", "user"]),
    );
  });

  it("demoting an admin ends the open links; other role changes keep them", async () => {
    const { owner, base, join, invite, members } = await setup();
    const second = await join("admin");
    const user = await join("user");
    await invite("admin");
    const before = (await members()).invites.length;
    const role = (who: User, to: Role) =>
      call(owner, "PATCH", `${base}/members/${who.userId}`, { role: to });
    expect((await role(user, "readonly")).status).toBe(200);
    expect((await members()).invites).toHaveLength(before);
    expect((await role(second, "user")).status).toBe(200);
    expect((await members()).invites).toEqual([]);
  });

  it("isn't undone by a request let in just before the removal", async () => {
    const { owner, ws, base, invite, join } = await setup();
    const user = await join("user");
    const actor: Actor = { userId: user.userId, name: "Gone", role: "user", avatarUrl: null };
    const stub = await getAgentByName(env.Workspace, ws.workspaceId);
    const run = async () => (await stub.run(actor, { op: "listMembers" })) as unknown;
    await run();
    await call(owner, "DELETE", `${base}/members/${user.userId}`);
    expect(await run()).toMatchObject({ error: { code: "forbidden" } });
    // Joining again does bring them back.
    const { token } = await invite();
    await call(user, "POST", `/invites/${token}`);
    expect(await run()).toContainEqual(
      expect.objectContaining({ id: user.userId, removed: false }),
    );
    expect((await connect(ws.workspaceId, user)).status).toBe(101);
  });

  it("removes a member: out at once, and the open links go too", async () => {
    const { owner, ws, base, join, invite, members } = await setup();
    const user = await join("user");
    const socket = await connect(ws.workspaceId, user);
    const { token } = await invite();
    expect((await call(owner, "DELETE", `${base}/members/${user.userId}`)).status).toBe(200);
    expect(await socket.closed).toBe(CLOSE_REVOKED);
    expect((await connect(ws.workspaceId, user)).status).toBe(403);
    expect((await call(user, "POST", `/invites/${token}`)).status).toBe(404);
    const left = await members();
    expect(left.members.map((m) => m.id)).toEqual([owner.userId]);
    expect(left.invites).toEqual([]);
    expect((await call(owner, "DELETE", `${base}/members/${user.userId}`)).status).toBe(404);

    const stub = await getAgentByName(env.Workspace, ws.workspaceId);
    const rows = await runInDurableObject(stub, (_i: WorkspaceAgent, state) =>
      state.storage.sql.exec("SELECT id, removed FROM members").toArray(),
    );
    expect(rows).toContainEqual({ id: user.userId, removed: 1 });
  });
});

describe("agents and removed members", () => {
  it("can still find the issues of someone who left, but not assign them more", async () => {
    const { owner, ws, base, join } = await setup();
    const user = await join("user");
    const stub = await getAgentByName(env.Workspace, ws.workspaceId);
    const actor = (u: User, name: string, role: Role): Actor => ({
      userId: u.userId,
      name,
      role,
      avatarUrl: null,
    });
    await stub.run(actor(user, "Gone", "user"), { op: "listMembers" });
    const boss = actor(owner, "Boss", "admin");
    const created = (await stub.run(boss, {
      op: "createProject",
      input: { key: "LEFT", name: "Left" },
    })) as { project: { id: string } };
    await stub.run(boss, {
      op: "createIssue",
      input: { projectId: created.project.id, title: "theirs", assigneeId: user.userId },
    });
    await call(owner, "DELETE", `${base}/members/${user.userId}`);

    const token = await mcpToken(owner.cookie);
    const tool = async (name: string, args: object) =>
      (
        await SELF.fetch(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: { workspace: ws.slug, ...args } },
          }),
        })
      ).text();
    expect(await tool("search_issues", { assignee: "Gone" })).toContain("LEFT-1");
    expect(await tool("save_issue", { project: "LEFT", title: "x", assignee: "Gone" })).toContain(
      "No member",
    );
  });
});

describe("workspace", () => {
  it("renames", async () => {
    const { owner, ws, base } = await setup();
    expect((await call(owner, "PATCH", base, { name: "  " })).status).toBe(400);
    expect((await call(owner, "PATCH", base, { name: " Acme " })).status).toBe(200);
    const me = await call<{ workspaces: { slug: string; name: string }[] }>(owner, "GET", "/me");
    expect(me.body.workspaces.find((w) => w.slug === ws.slug)?.name).toBe("Acme");
  });

  it("deletes: everyone out, nothing stored, the URL free again", async () => {
    const { owner, ws, base, join, invite } = await setup();
    const user = await join("user");
    const { token } = await invite();
    const sockets = [await connect(ws.workspaceId, owner), await connect(ws.workspaceId, user)];
    expect((await call(owner, "DELETE", base)).status).toBe(200);
    for (const s of sockets) expect(await s.closed).toBe(CLOSE_REVOKED);
    for (const who of [owner, user]) expect((await connect(ws.workspaceId, who)).status).toBe(403);
    expect((await call(user, "POST", `/invites/${token}`)).status).toBe(404);
    const { body } = await call<{ available: boolean }>(
      owner,
      "GET",
      `/workspaces/available?slug=${ws.slug}`,
    );
    expect(body.available).toBe(true);
    // The wipe runs from an alarm, moments later.
    await vi.waitFor(
      async () => {
        const tables = await runInDurableObject(
          env.Workspace.get(env.Workspace.idFromName(ws.workspaceId)),
          (_i: WorkspaceAgent, state) =>
            state.storage.sql
              .exec("SELECT name FROM sqlite_master WHERE name = 'issues'")
              .toArray(),
        );
        expect(tables).toEqual([]);
      },
      { timeout: 4000, interval: 100 },
    );
  });
});

describe("connected agents", () => {
  const mcp = async (token: string) =>
    (
      await SELF.fetch(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      })
    ).status;
  const agentsOf = async (user: User) =>
    (await call<{ agents: ConnectedAgent[] }>(user, "GET", "/agents")).body.agents;

  it("lists only the user's own, by name, and disconnecting ends the agent's access", async () => {
    const user = await devLogin(uniqueName("agent"));
    const other = await devLogin(uniqueName("other"));
    const token = await mcpToken(user.cookie);
    const agents = await agentsOf(user);
    expect(agents.map((a) => a.name)).toEqual(["Test agent"]);
    expect(Math.abs(agents[0]!.connectedAt - Date.now())).toBeLessThan(60_000);
    expect(await agentsOf(other)).toEqual([]);

    await call(other, "DELETE", `/agents/${agents[0]!.id}`);
    expect(await mcp(token)).not.toBe(401);
    expect(await agentsOf(user)).toHaveLength(1);

    expect((await call(user, "DELETE", `/agents/${agents[0]!.id}`)).status).toBe(200);
    expect(await agentsOf(user)).toEqual([]);
    expect(await mcp(token)).toBe(401);
  });
});
