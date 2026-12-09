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
  const res = await SELF.fetch("https://quollo.test/api/dev-login", {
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
    const ws = await createWorkspace(env.DIRECTORY, owner.userId, {
      slug: uniqueName("w"),
      name: "W",
    });
    const url = `https://quollo.test/agents/workspace/${ws.workspaceId}`;
    const upgrade = { Upgrade: "websocket" };

    expect((await SELF.fetch(url, { headers: upgrade })).status).toBe(401);
    expect(
      (await SELF.fetch(url, { headers: { ...upgrade, cookie: stranger.cookie } })).status,
    ).toBe(403);
    const ok = await SELF.fetch(url, { headers: { ...upgrade, cookie: owner.cookie } });
    expect(ok.status).toBe(101);
    ok.webSocket?.accept();
    ok.webSocket?.close();
  });

  it("streams changes live to connected clients", async () => {
    const owner = await devLogin(uniqueName("owner"));
    const ws = await createWorkspace(env.DIRECTORY, owner.userId, {
      slug: uniqueName("w"),
      name: "W",
    });
    const res = await SELF.fetch(`https://quollo.test/agents/workspace/${ws.workspaceId}`, {
      headers: { Upgrade: "websocket", cookie: owner.cookie },
    });
    const socket = res.webSocket!;
    socket.accept();

    const received: ChangeMessage[] = [];
    const replies = new Map<string, (v: unknown) => void>();
    socket.addEventListener("message", (e) => {
      const msg = JSON.parse(e.data as string);
      if (msg.type === "quollo:changes") received.push(msg);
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

    await expect
      .poll(() => received.flatMap((m) => m.changes).map((c) => c.entity))
      .toContain("issue");
    socket.close();
  });

  it("reauthorize closes only that member's sockets: reconnect on role change, revoke on removal", async () => {
    const owner = await devLogin(uniqueName("owner"));
    const member = await devLogin(uniqueName("member"));
    const ws = await createWorkspace(env.DIRECTORY, owner.userId, {
      slug: uniqueName("w"),
      name: "W",
    });
    await env.DIRECTORY.prepare(
      "INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, 'user', ?)",
    )
      .bind(member.userId, ws.workspaceId, Date.now())
      .run();

    /** Opens a socket and waits for an RPC round trip, so onConnect has registered it. */
    const connect = async (cookie: string) => {
      const res = await SELF.fetch(`https://quollo.test/agents/workspace/${ws.workspaceId}`, {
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
    const state = {
      actor: { userId: "u", role: "user" as const, name: "u", avatarUrl: null },
      connectedAt: 0,
    };
    expect(isExpired(state, MAX_CONNECTION_AGE_MS)).toBe(false);
    expect(isExpired(state, MAX_CONNECTION_AGE_MS + 1)).toBe(true);
    expect(isExpired(undefined)).toBe(true);
  });
});

describe("MCP", () => {
  const mcp = (body: unknown, token = "test-mcp-token") =>
    SELF.fetch("https://quollo.test/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify(body),
    });

  async function rpc<T>(method: string, params?: unknown): Promise<T> {
    const res = await mcp({ jsonrpc: "2.0", id: 1, method, params });
    const text = await res.text();
    // Responses may be JSON or a single SSE event.
    const json = JSON.parse(
      text.startsWith("{")
        ? text
        : text
            .split("\n")
            .find((l) => l.startsWith("data:"))!
            .slice(5),
    );
    return json.result as T;
  }

  type ToolResult = { isError?: boolean; content: { text: string }[]; structuredContent?: unknown };
  const callTool = (name: string, args: Record<string, unknown>) =>
    rpc<ToolResult>("tools/call", { name, arguments: args });
  /** The structured result, checked against its text copy. */
  async function call<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
    const r = await callTool(name, args);
    if (r.isError) throw new Error(`${name} failed: ${r.content[0]?.text}`);
    expect(JSON.parse(r.content[0]!.text)).toEqual(r.structuredContent);
    return r.structuredContent as T;
  }

  /** A workspace the MCP dev user (MCP_DEV_USER=agent) belongs to, with one project. */
  async function agentWorkspace(projectKey: string) {
    const agentUser = await upsertUser(env.DIRECTORY, {
      provider: "dev",
      subject: "agent",
      name: "agent",
      avatarUrl: null,
    });
    const ws = await createWorkspace(env.DIRECTORY, agentUser.id, {
      slug: uniqueName("mcp"),
      name: "MCP",
    });
    const { getAgentByName } = await import("agents");
    const stub = await getAgentByName(env.Workspace, ws.workspaceId);
    await stub.run(
      { userId: agentUser.id, role: "admin", name: "agent", avatarUrl: null },
      { op: "createProject", input: { key: projectKey, name: projectKey } },
    );
    return ws.slug;
  }

  it("rejects requests without the token", async () => {
    expect((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "wrong")).status).toBe(401);
  });

  it("lists tools with annotations and output schemas", async () => {
    type Tool = {
      name: string;
      annotations?: Record<string, unknown>;
      outputSchema?: { type: string };
    };
    const { tools } = await rpc<{ tools: Tool[] }>("tools/list");
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect([...byName.keys()].toSorted()).toEqual([
      "add_comment",
      "add_relation",
      "delete_issue",
      "get_issue",
      "list_comments",
      "list_projects",
      "remove_relation",
      "save_issue",
      "search_issues",
    ]);
    expect(tools.filter((t) => t.annotations?.openWorldHint !== false).map((t) => t.name)).toEqual(
      [],
    );
    expect(tools.filter((t) => t.outputSchema?.type !== "object").map((t) => t.name)).toEqual([]);
    expect(byName.get("get_issue")!.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get("delete_issue")!.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    // An update overwrites the description and replaces labels.
    expect(byName.get("save_issue")!.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(byName.get("add_comment")!.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
  });

  it("creates an issue that shows up in the workspace, with names instead of ids", async () => {
    const workspace = await agentWorkspace("AI");
    const saved = await call("save_issue", {
      workspace,
      project: "AI",
      title: "Written by an agent",
      assignee: "me",
      priority: 2,
      labels: ["bug"],
    });
    expect(saved.issue).toMatchObject({
      key: "AI-1",
      assignee: "agent",
      labels: ["bug"],
      priority: 2,
      parent: null,
    });
    expect(saved.issue).not.toHaveProperty("assigneeId");
    expect(saved.issue).not.toHaveProperty("labelIds");

    const child = await call("save_issue", {
      workspace,
      project: "AI",
      title: "Child",
      parent: "AI-1",
    });
    expect(child.issue.parent).toBe("AI-1");

    const found = await call("search_issues", { workspace, query: "agent" });
    expect(found.issues.map((i: { key: string }) => i.key)).toEqual(["AI-1"]);
    expect(found.total).toBe(1);
    expect(found.nextCursor).toBeUndefined();

    const missing = await callTool("get_issue", { workspace, issue: "AI-99" });
    expect(missing.isError).toBe(true);
    const noProject = await callTool("search_issues", { workspace, project: "NOPE" });
    expect(noProject.content[0]!.text).toMatch(/Projects: AI/);
  });

  it("filters and pages search results", async () => {
    const workspace = await agentWorkspace("PG");
    for (const title of ["One", "Two", "Three"])
      await call("save_issue", { workspace, project: "PG", title });
    await call("save_issue", { workspace, issue: "PG-2", assignee: "me", status: "todo" });

    const mine = await call("search_issues", { workspace, assignee: "me" });
    expect(mine.issues.map((i: { key: string }) => i.key)).toEqual(["PG-2"]);
    const todo = await call("search_issues", { workspace, status: "todo", project: "pg" });
    expect(todo.total).toBe(1);

    const page1 = await call("search_issues", { workspace, project: "PG", limit: 2 });
    expect(page1.total).toBe(3);
    expect(page1.nextCursor).toBe("2");
    const page2 = await call("search_issues", {
      workspace,
      project: "PG",
      limit: 2,
      cursor: page1.nextCursor,
    });
    expect(page2.issues).toHaveLength(1);
    expect(page2.nextCursor).toBeUndefined();
    const keys = [...page1.issues, ...page2.issues].map((i: { key: string }) => i.key);
    expect(keys.toSorted()).toEqual(["PG-1", "PG-2", "PG-3"]);
  });

  it("caps comments in get_issue and pages the rest with list_comments", async () => {
    const workspace = await agentWorkspace("CM");
    await call("save_issue", { workspace, project: "CM", title: "Long thread" });
    for (let n = 1; n <= 22; n++)
      await call("add_comment", { workspace, issue: "CM-1", body: `comment ${n}` });

    const got = await call("get_issue", { workspace, issue: "CM-1" });
    expect(got.commentCount).toBe(22);
    expect(got.comments).toHaveLength(20);
    expect(got.comments[0]).toMatchObject({ author: "agent", body: "comment 22" });
    expect(got.project).toBe("CM");
    expect(got.createdBy).toBe("agent");

    const page = await call("list_comments", { workspace, issue: "CM-1", limit: 20, cursor: "20" });
    expect(page.comments.map((c: { body: string }) => c.body)).toEqual(["comment 2", "comment 1"]);
    expect(page.total).toBe(22);
    expect(page.nextCursor).toBeUndefined();
  });

  it("saves labels by name, relates issues and deletes them", async () => {
    const workspace = await agentWorkspace("REL");
    await call("save_issue", {
      workspace,
      project: "REL",
      title: "Blocker",
      labels: ["Bug", "backend"],
    });
    await call("save_issue", { workspace, project: "REL", title: "Blocked", labels: ["bug"] });

    const listed = await call("list_projects", { workspace });
    expect(listed.projects).toEqual([{ key: "REL", name: "REL" }]);
    expect(listed.labels.map((l: { name: string }) => l.name)).toEqual(["Bug", "backend"]);

    await call("add_relation", { workspace, issue: "REL-2", type: "blocked_by", other: "REL-1" });
    const got = await call("get_issue", { workspace, issue: "REL-1" });
    expect(got.labels.toSorted()).toEqual(["Bug", "backend"]);
    expect(got.relations).toEqual([
      { type: "blocks", issue: { key: "REL-2", title: "Blocked", status: "backlog" } },
    ]);

    expect(await call("delete_issue", { workspace, issue: "REL-1" })).toEqual({ deleted: "REL-1" });
    expect((await callTool("get_issue", { workspace, issue: "REL-1" })).isError).toBe(true);
    expect((await call("get_issue", { workspace, issue: "REL-2" })).relations).toEqual([]);
  });
});
