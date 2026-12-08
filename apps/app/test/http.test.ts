import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  type ChangeMessage,
  CLOSE_REAUTHENTICATE,
  CLOSE_REVOKED,
  type Issue,
  MAX_CONNECTION_AGE_MS,
} from "../src/shared/model";
import { isExpired } from "../src/worker/workspace";
import { createWorkspace, upsertUser } from "../src/worker/directory";
import { uniqueName } from "./helpers";

async function devLogin(name: string) {
  const res = await SELF.fetch("https://quolo.test/api/dev-login", {
    method: "POST",
    body: JSON.stringify({ name }),
    headers: { "content-type": "application/json" },
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const { user } = await res.json<{ user: { id: string } }>();
  return { cookie, userId: user.id };
}

describe("workspace access", () => {
  it("requires a session and membership to reach a workspace", async () => {
    const owner = await devLogin(uniqueName("owner"));
    const stranger = await devLogin(uniqueName("stranger"));
    const ws = await createWorkspace(env.DIRECTORY, owner.userId, { slug: uniqueName("w"), name: "W" });
    const url = `https://quolo.test/agents/workspace/${ws.workspaceId}`;
    const upgrade = { Upgrade: "websocket" };

    expect((await SELF.fetch(url, { headers: upgrade })).status).toBe(401);
    expect((await SELF.fetch(url, { headers: { ...upgrade, cookie: stranger.cookie } })).status).toBe(403);
    const ok = await SELF.fetch(url, { headers: { ...upgrade, cookie: owner.cookie } });
    expect(ok.status).toBe(101);
    ok.webSocket?.accept();
    ok.webSocket?.close();
  });

  it("streams changes live to connected clients", async () => {
    const owner = await devLogin(uniqueName("owner"));
    const ws = await createWorkspace(env.DIRECTORY, owner.userId, { slug: uniqueName("w"), name: "W" });
    const res = await SELF.fetch(`https://quolo.test/agents/workspace/${ws.workspaceId}`, {
      headers: { Upgrade: "websocket", cookie: owner.cookie },
    });
    const socket = res.webSocket!;
    socket.accept();

    const received: ChangeMessage[] = [];
    const replies = new Map<string, (v: unknown) => void>();
    socket.addEventListener("message", (e) => {
      const msg = JSON.parse(e.data as string);
      if (msg.type === "quolo:changes") received.push(msg);
      if (msg.type === "rpc" && msg.done !== false) replies.get(msg.id)?.(msg);
    });
    const call = (method: string, args: unknown[]) =>
      new Promise<{ success: boolean; result?: unknown; error?: string }>((resolve) => {
        const id = crypto.randomUUID();
        replies.set(id, resolve as (v: unknown) => void);
        socket.send(JSON.stringify({ type: "rpc", id, method, args }));
      });

    const created = await call("createProject", [{ key: "LIVE", name: "Live" }]);
    expect(created.success).toBe(true);
    const projectId = (created.result as { project: { id: string } }).project.id;
    const issue = await call("createIssue", [{ projectId, title: "Hello live" }]);
    expect((issue.result as { issue: Issue }).issue.key).toBe("LIVE-1");

    await expect.poll(() => received.flatMap((m) => m.changes).map((c) => c.entity)).toContain("issue");
    socket.close();
  });

  it("reauthorize closes only that member's sockets: reconnect on role change, revoke on removal", async () => {
    const owner = await devLogin(uniqueName("owner"));
    const member = await devLogin(uniqueName("member"));
    const ws = await createWorkspace(env.DIRECTORY, owner.userId, { slug: uniqueName("w"), name: "W" });
    await env.DIRECTORY.prepare(
      "INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, 'user', ?)",
    )
      .bind(member.userId, ws.workspaceId, Date.now())
      .run();

    /** Opens a socket and waits for an RPC round trip, so onConnect has registered it. */
    const connect = async (cookie: string) => {
      const res = await SELF.fetch(`https://quolo.test/agents/workspace/${ws.workspaceId}`, {
        headers: { Upgrade: "websocket", cookie },
      });
      const socket = res.webSocket!;
      let closeCode: number | null = null;
      const closed = new Promise<number>((resolve) =>
        socket.addEventListener("close", (e) => resolve((closeCode = e.code))),
      );
      const replies = new Map<string, (ok: boolean) => void>();
      socket.addEventListener("message", (e) => {
        const msg = JSON.parse(e.data as string);
        if (msg.type === "rpc" && msg.done !== false) replies.get(msg.id)?.(msg.success);
      });
      socket.accept();
      const ping = () =>
        new Promise<boolean>((resolve) => {
          const id = crypto.randomUUID();
          replies.set(id, resolve);
          socket.send(JSON.stringify({ type: "rpc", id, method: "snapshot", args: [] }));
        });
      expect(await ping()).toBe(true);
      // Wrapped in an object: an async function returning `closed` itself would await it.
      return { closed, ping, isOpen: () => closeCode === null };
    };

    const ownerSocket = await connect(owner.cookie);
    const memberSocket = await connect(member.cookie);
    const { getAgentByName } = await import("agents");
    const stub = await getAgentByName(env.Workspace, ws.workspaceId);

    // Role change: only the member's socket is closed, with the reconnect code.
    expect(await stub.reauthorize(member.userId)).toBe(1);
    expect(await memberSocket.closed).toBe(CLOSE_REAUTHENTICATE);
    expect(ownerSocket.isOpen()).toBe(true);
    expect(await ownerSocket.ping()).toBe(true);

    // Removal: the owner's socket is closed with the revoked code.
    expect(await stub.reauthorize(owner.userId, true)).toBe(1);
    expect(await ownerSocket.closed).toBe(CLOSE_REVOKED);
  });
});

describe("connection age", () => {
  it("expires connections after the max age", () => {
    const state = { actor: { userId: "u", role: "user" as const, name: "u", avatarUrl: null }, connectedAt: 0 };
    expect(isExpired(state, MAX_CONNECTION_AGE_MS)).toBe(false);
    expect(isExpired(state, MAX_CONNECTION_AGE_MS + 1)).toBe(true);
    expect(isExpired(undefined)).toBe(true);
  });
});

describe("MCP", () => {
  const mcp = (body: unknown, token = "test-mcp-token") =>
    SELF.fetch("https://quolo.test/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify(body),
    });

  async function callTool(name: string, args: Record<string, unknown>) {
    const res = await mcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const text = await res.text();
    // Responses may be JSON or a single SSE event.
    const json = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
    return json.result as { isError?: boolean; content: { text: string }[] };
  }

  it("rejects requests without the token", async () => {
    expect((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "wrong")).status).toBe(401);
  });

  it("creates an issue that shows up in the workspace", async () => {
    // MCP_DEV_USER=agent is created on first MCP request; give it a workspace with a project.
    const agentUser = await upsertUser(env.DIRECTORY, { provider: "dev", subject: "agent", name: "agent", avatarUrl: null });
    const ws = await createWorkspace(env.DIRECTORY, agentUser.id, { slug: uniqueName("mcp"), name: "MCP" });
    const { getAgentByName } = await import("agents");
    const stub = await getAgentByName(env.Workspace, ws.workspaceId);
    await stub.run(
      { userId: agentUser.id, role: "admin", name: "agent", avatarUrl: null },
      { op: "createProject", input: { key: "AI", name: "AI" } },
    );

    const saved = await callTool("save_issue", {
      workspace: ws.slug,
      project: "AI",
      title: "Written by an agent",
      assignee: "me",
      priority: 2,
    });
    expect(saved.isError).toBeFalsy();
    expect(JSON.parse(saved.content[0]!.text).issue.key).toBe("AI-1");

    const found = await callTool("search_issues", { workspace: ws.slug, query: "agent" });
    expect(JSON.parse(found.content[0]!.text).map((i: Issue) => i.key)).toEqual(["AI-1"]);

    const missing = await callTool("get_issue", { workspace: ws.slug, issue: "AI-99" });
    expect(missing.isError).toBe(true);
  });

  it("saves labels by name, relates issues and deletes them", async () => {
    const agentUser = await upsertUser(env.DIRECTORY, { provider: "dev", subject: "agent", name: "agent", avatarUrl: null });
    const ws = await createWorkspace(env.DIRECTORY, agentUser.id, { slug: uniqueName("mcp"), name: "MCP" });
    const { getAgentByName } = await import("agents");
    const stub = await getAgentByName(env.Workspace, ws.workspaceId);
    await stub.run(
      { userId: agentUser.id, role: "admin", name: "agent", avatarUrl: null },
      { op: "createProject", input: { key: "REL", name: "Rel" } },
    );
    const json = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text);

    const a = await callTool("save_issue", { workspace: ws.slug, project: "REL", title: "Blocker", labels: ["Bug", "backend"] });
    expect(a.isError).toBeFalsy();
    await callTool("save_issue", { workspace: ws.slug, project: "REL", title: "Blocked", labels: ["bug"] });

    const listed = json(await callTool("list_projects", { workspace: ws.slug }));
    expect(listed.labels.map((l: { name: string }) => l.name)).toEqual(["Bug", "backend"]);

    const rel = await callTool("add_relation", { workspace: ws.slug, issue: "REL-2", type: "blocked_by", other: "REL-1" });
    expect(rel.isError).toBeFalsy();
    const got = json(await callTool("get_issue", { workspace: ws.slug, issue: "REL-1" }));
    expect(got.labels.map((l: { name: string }) => l.name).toSorted()).toEqual(["Bug", "backend"]);
    expect(got.relations).toEqual([{ type: "blocks", issue: { key: "REL-2", title: "Blocked", status: "backlog" } }]);

    const deleted = await callTool("delete_issue", { workspace: ws.slug, issue: "REL-1" });
    expect(json(deleted)).toEqual({ deleted: "REL-1" });
    expect((await callTool("get_issue", { workspace: ws.slug, issue: "REL-1" })).isError).toBe(true);
    expect(json(await callTool("get_issue", { workspace: ws.slug, issue: "REL-2" })).relations).toEqual([]);
  });
});
