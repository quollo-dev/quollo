import { SELF, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type ChangeMessage,
  CLOSE_REAUTHENTICATE,
  CLOSE_REVOKED,
  CLOSE_TOO_MANY_CONNECTIONS,
  type Issue,
  MAX_CONNECTION_AGE_MS,
  type Snapshot,
} from "../src/shared/model";
import { isExpired } from "../src/worker/workspace";
import { createWorkspace } from "../src/worker/directory";
import { uniqueName } from "./helpers";

async function devLogin(name: string) {
  const res = await SELF.fetch("https://quollo.test/api/dev-login", {
    method: "POST",
    body: JSON.stringify({ name }),
    // Each sign-in from its own address, so the per-IP sign-in limit never trips across tests.
    headers: { "content-type": "application/json", "cf-connecting-ip": uniqueName("ip") },
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const { user } = await res.json<{ user: { id: string } }>();
  return { cookie, userId: user.id };
}

const ORIGIN = "https://quollo.test";
const REDIRECT = "http://localhost:9/cb";

function b64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]!);

/** Registers a public MCP client and opens its consent page as the signed-in user. */
async function startAuthorization(cookie: string, scope = "mcp") {
  const reg = await SELF.fetch(`${ORIGIN}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": uniqueName("ip") },
    body: JSON.stringify({
      client_name: "Test agent",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(reg.status).toBe(201);
  const { client_id } = await reg.json<{ client_id: string }>();
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT,
    scope,
    state: "xyz",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  const page = await SELF.fetch(`${ORIGIN}/authorize?${query}`, {
    headers: { cookie },
    redirect: "manual",
  });
  return { client_id, verifier, query, page };
}

/** Answers a consent page; returns the redirect back to the client. */
async function decide(cookie: string, page: Response, decision: "approve" | "deny"): Promise<URL> {
  expect(page.status).toBe(200);
  const html = await page.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)![1]!;
  const user = /name="user" value="([^"]+)"/.exec(html)![1]!;
  const res = await SELF.fetch(`${ORIGIN}/authorize`, {
    method: "POST",
    headers: { cookie: [cookie, ...cookiesOf(page)].join("; ") },
    body: new URLSearchParams({ handle, user, decision }),
    redirect: "manual",
  });
  expect(res.status).toBe(302);
  return new URL(res.headers.get("location")!);
}

/** The full MCP sign-in a client does: register, consent as `cookie`'s user, exchange the code. */
async function mcpToken(cookie: string, scope = "mcp"): Promise<string> {
  const { client_id, verifier, page } = await startAuthorization(cookie, scope);
  const back = await decide(cookie, page, "approve");
  expect(back.searchParams.get("state")).toBe("xyz");
  const res = await SELF.fetch(`${ORIGIN}/oauth/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: back.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      client_id,
      code_verifier: verifier,
      resource: `${ORIGIN}/mcp`,
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json<{ access_token: string }>()).access_token;
}

describe("sign-in", () => {
  it("lists the configured providers without a session", async () => {
    const res = await SELF.fetch(`${ORIGIN}/api/auth/providers`);
    expect(await res.json()).toEqual({ github: true, google: false, devLogin: true });
  });

  it("starts GitHub sign-in with PKCE and a state cookie", async () => {
    const res = await SELF.fetch(`${ORIGIN}/auth/github?next=/acme`, { redirect: "manual" });
    expect(res.status).toBe(302);
    const target = new URL(res.headers.get("location")!);
    expect(target.origin + target.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(target.searchParams.get("code_challenge_method")).toBe("S256");
    expect(target.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/github/callback`);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^__Host-quollo_login_github=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Path=/;");
    expect(cookie).not.toContain("Domain");
  });

  it("refuses unconfigured providers and a callback without its state cookie", async () => {
    expect((await SELF.fetch(`${ORIGIN}/auth/google`, { redirect: "manual" })).status).toBe(404);
    const start = await SELF.fetch(`${ORIGIN}/auth/github`, { redirect: "manual" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const noCookie = await SELF.fetch(`${ORIGIN}/auth/github/callback?code=c&state=${state}`, {
      redirect: "manual",
    });
    expect(noCookie.status).toBe(400);
    const wrongState = await SELF.fetch(`${ORIGIN}/auth/github/callback?code=c&state=other`, {
      headers: { cookie: cookiesOf(start).join("; ") },
      redirect: "manual",
    });
    expect(wrongState.status).toBe(400);
  });

  it("only returns to same-origin paths", async () => {
    const { safeNext } = await import("../src/worker/login");
    expect(safeNext("/authorize?x=1")).toBe("/authorize?x=1");
    expect(safeNext("//evil.com")).toBe("/");
    expect(safeNext("/\\evil.com")).toBe("/");
    expect(safeNext("https://evil.com")).toBe("/");
    expect(safeNext("/\t/evil.com")).toBe("/");
    expect(safeNext("/.//evil.com")).toBe("/");
    expect(safeNext(undefined)).toBe("/");
  });
});

describe("MCP authorization", () => {
  it("sends signed-out users to sign in, then back to the consent page", async () => {
    const { page, query } = await startAuthorization("");
    expect(page.status).toBe(302);
    const to = new URL(page.headers.get("location")!);
    expect(to.pathname).toBe("/");
    expect(to.searchParams.get("next")).toBe(`/authorize?${query}`);
  });

  it("shows who is asking and where access goes, escaped", async () => {
    const user = await devLogin(uniqueName("consent"));
    const { page } = await startAuthorization(user.cookie);
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    const html = await page.clone().text();
    expect(html).toContain("Test agent");
    expect(html).toContain("localhost");
    expect(html).toContain("not verified");
  });

  it("returns access_denied when the user denies", async () => {
    const user = await devLogin(uniqueName("deny"));
    const { page } = await startAuthorization(user.cookie);
    const back = await decide(user.cookie, page, "deny");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("xyz");
  });

  it("challenges /mcp without a token, pointing at the resource metadata", async () => {
    const res = await SELF.fetch(`${ORIGIN}/mcp`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
    const meta = await SELF.fetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    expect(await meta.json()).toMatchObject({
      resource: `${ORIGIN}/mcp`,
      authorization_servers: [ORIGIN],
    });
  });
});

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

  it("caps a user's sockets and calls per workspace", async () => {
    const owner = await devLogin(uniqueName("owner"));
    const ws = await createWorkspace(env.DIRECTORY, owner.userId, {
      slug: uniqueName("w"),
      name: "W",
    });
    const open = async () => {
      const res = await SELF.fetch(`${ORIGIN}/agents/workspace/${ws.workspaceId}`, {
        headers: { Upgrade: "websocket", cookie: owner.cookie },
      });
      const socket = res.webSocket!;
      const closed = new Promise<number>((resolve) =>
        socket.addEventListener("close", (e) => resolve(e.code)),
      );
      const replies = new Map<string, (r: { success: boolean; error?: string }) => void>();
      socket.addEventListener("message", (e) => {
        const msg = JSON.parse(e.data as string);
        if (msg.type === "rpc" && msg.done !== false) replies.get(msg.id)?.(msg);
      });
      socket.accept();
      const call = () =>
        new Promise<{ success: boolean; error?: string }>((resolve) => {
          const id = crypto.randomUUID();
          replies.set(id, resolve);
          socket.send(JSON.stringify({ type: "rpc", id, method: "changesSince", args: [0] }));
        });
      return { socket, closed, call };
    };

    const sockets: Awaited<ReturnType<typeof open>>[] = [];
    for (let i = 0; i < 10; i++) {
      const s = await open();
      // A round trip, so onConnect has registered it before the next one counts.
      expect((await s.call()).success).toBe(true);
      sockets.push(s);
    }
    expect(await (await open()).closed).toBe(CLOSE_TOO_MANY_CONNECTIONS);

    // 10 calls spent above; a burst of 60 more runs past the budget of 60.
    const burst = await Promise.all(Array.from({ length: 60 }, () => sockets[0]!.call()));
    expect(burst.some((r) => !r.success && r.error?.includes("Too many requests"))).toBe(true);
    for (const s of sockets) s.socket.close();
  });

  it("starts a new workspace with a project named after it", async () => {
    const owner = await devLogin(uniqueName("owner"));
    const res = await SELF.fetch(`${ORIGIN}/api/workspaces`, {
      method: "POST",
      body: JSON.stringify({ name: "hod", slug: uniqueName("hod") }),
      headers: { "content-type": "application/json", origin: ORIGIN, cookie: owner.cookie },
    });
    expect(res.status).toBe(200);
    const ws = await res.json<{ workspaceId: string }>();
    const { getAgentByName } = await import("agents");
    const stub = await getAgentByName(env.Workspace, ws.workspaceId);
    const projects = (await stub.run(
      { userId: owner.userId, role: "admin", name: "owner", avatarUrl: null },
      { op: "listProjects" },
    )) as { key: string; name: string }[];
    expect(projects.map((p) => [p.key, p.name])).toEqual([["HOD", "hod"]]);
  });

  it("refuses oversized API bodies", async () => {
    const owner = await devLogin(uniqueName("owner"));
    const res = await SELF.fetch(`${ORIGIN}/api/workspaces`, {
      method: "POST",
      body: JSON.stringify({ name: "x".repeat(2 * 1024 * 1024), slug: uniqueName("big") }),
      headers: { "content-type": "application/json", origin: ORIGIN, cookie: owner.cookie },
    });
    expect(res.status).toBe(413);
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

describe("hardening", () => {
  /** Opens a workspace socket for `cookie`, collecting every message it receives. */
  async function openSocket(
    workspaceId: string,
    cookie: string,
    headers: Record<string, string> = {},
  ) {
    const res = await SELF.fetch(`${ORIGIN}/agents/workspace/${workspaceId}`, {
      headers: { Upgrade: "websocket", cookie, ...headers },
    });
    expect(res.status).toBe(101);
    const socket = res.webSocket!;
    const messages: { type: string; [k: string]: unknown }[] = [];
    const closed = new Promise<number>((resolve) =>
      socket.addEventListener("close", (e) => resolve(e.code)),
    );
    socket.addEventListener("message", (e) => messages.push(JSON.parse(e.data as string)));
    socket.accept();
    // An RPC round trip, so onConnect has run.
    const id = crypto.randomUUID();
    socket.send(JSON.stringify({ type: "rpc", id, method: "snapshot", args: [] }));
    await expect.poll(() => messages.some((m) => m.id === id)).toBe(true);
    return { socket, messages, closed: { promise: closed } };
  }

  async function ownedWorkspace() {
    const owner = await devLogin(uniqueName("owner"));
    const ws = await createWorkspace(env.DIRECTORY, owner.userId, {
      slug: uniqueName("w"),
      name: "W",
    });
    return { owner, workspaceId: ws.workspaceId };
  }

  it("sets the session cookie host-only and Secure, with the __Host- prefix", async () => {
    const res = await SELF.fetch(`${ORIGIN}/api/dev-login`, {
      method: "POST",
      body: JSON.stringify({ name: uniqueName("c") }),
      headers: { "content-type": "application/json", "cf-connecting-ip": uniqueName("ip") },
    });
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^__Host-quollo_session=/);
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Path=/;");
    expect(cookie).not.toContain("Domain");
  });

  it("refuses cross-origin writes and WebSocket upgrades", async () => {
    const { owner, workspaceId } = await ownedWorkspace();
    const create = (headers: Record<string, string>) =>
      SELF.fetch(`${ORIGIN}/api/workspaces`, {
        method: "POST",
        headers: { cookie: owner.cookie, "content-type": "application/json", ...headers },
        body: JSON.stringify({ name: "X", slug: uniqueName("x") }),
      });
    expect((await create({ origin: "https://evil.test" })).status).toBe(403);
    expect((await create({ "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await create({ origin: ORIGIN, "sec-fetch-site": "same-origin" })).status).toBe(200);

    const upgrade = (origin: string) =>
      SELF.fetch(`${ORIGIN}/agents/workspace/${workspaceId}`, {
        headers: { Upgrade: "websocket", cookie: owner.cookie, origin },
      });
    expect((await upgrade("https://evil.test")).status).toBe(403);
    const ok = await upgrade(ORIGIN);
    expect(ok.status).toBe(101);
    ok.webSocket?.accept();
    ok.webSocket?.close();
  });

  it("logout ends every session of the user and closes their sockets", async () => {
    const { owner, workspaceId } = await ownedWorkspace();
    // A second session for the same user (dev login reuses the account by name).
    const name = await (
      await SELF.fetch(`${ORIGIN}/api/me`, { headers: { cookie: owner.cookie } })
    ).json<{ user: { name: string } }>();
    const other = await devLogin(name.user.name);
    expect(other.userId).toBe(owner.userId);
    const open = await openSocket(workspaceId, other.cookie);

    const out = await SELF.fetch(`${ORIGIN}/api/logout`, {
      method: "POST",
      headers: { cookie: owner.cookie },
    });
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toMatch(/^__Host-quollo_session=;.*Max-Age=0/);
    for (const cookie of [owner.cookie, other.cookie])
      expect((await SELF.fetch(`${ORIGIN}/api/me`, { headers: { cookie } })).status).toBe(401);
    expect(await open.closed.promise).toBe(CLOSE_REAUTHENTICATE);
    const again = await SELF.fetch(`${ORIGIN}/agents/workspace/${workspaceId}`, {
      headers: { Upgrade: "websocket", cookie: other.cookie },
    });
    expect(again.status).toBe(401);
  });

  it("rate-limits sign-ins per IP", async () => {
    const ip = uniqueName("ip");
    const attempt = () =>
      SELF.fetch(`${ORIGIN}/api/dev-login`, {
        method: "POST",
        body: JSON.stringify({ name: uniqueName("r") }),
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
      });
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await attempt()).status);
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    const last = await attempt();
    expect(last.status).toBe(429);
    expect(last.headers.get("retry-after")).toBe("60");
  });

  it("only allows dev login on a loopback or .test origin", async () => {
    const { devLoginEnabled } = await import("../src/worker/index");
    const on = (PUBLIC_ORIGIN: string) => devLoginEnabled({ DEV_LOGIN: "true", PUBLIC_ORIGIN });
    expect(on("http://localhost:5173")).toBe(true);
    expect(on("http://127.0.0.1:8787")).toBe(true);
    expect(on("https://quollo.test")).toBe(true);
    expect(on("https://quollo.app")).toBe(false);
    expect(on("")).toBe(false);
    expect(devLoginEnabled({ DEV_LOGIN: "false", PUBLIC_ORIGIN: "http://localhost" })).toBe(false);
  });

  it("ignores client writes to the agent's shared state", async () => {
    const { owner, workspaceId } = await ownedWorkspace();
    const writer = await openSocket(workspaceId, owner.cookie);
    const watcher = await openSocket(workspaceId, owner.cookie);
    writer.socket.send(JSON.stringify({ type: "cf_agent_state", state: { injected: true } }));
    await expect
      .poll(() => writer.messages.some((m) => m.type === "cf_agent_state_error"))
      .toBe(true);
    expect(watcher.messages.some((m) => JSON.stringify(m).includes("injected"))).toBe(false);
    writer.socket.close();
    watcher.socket.close();
  });

  /** One socket RPC call; resolves with the reply frame. */
  async function rpc(
    s: Awaited<ReturnType<typeof openSocket>>,
    method: string,
    args: unknown[] = [],
  ): Promise<{ success: boolean; result?: unknown; error?: string }> {
    const id = crypto.randomUUID();
    s.socket.send(JSON.stringify({ type: "rpc", id, method, args }));
    await expect.poll(() => s.messages.some((m) => m.id === id)).toBe(true);
    return s.messages.find((m) => m.id === id) as never;
  }

  it("refuses sub-agent routes, SDK headers and plain HTTP", async () => {
    const { owner, workspaceId } = await ownedWorkspace();
    const root = `${ORIGIN}/agents/workspace/${workspaceId}`;
    const upgrade = { Upgrade: "websocket", cookie: owner.cookie };

    // `/sub/` tails would open nested facets: hidden databases outside the workspace's caps.
    for (const tail of [
      "/sub/workspace-agent/f1",
      "/sub/workspace-agent/f1/sub/workspace-agent/n1",
    ])
      expect((await SELF.fetch(root + tail, { headers: upgrade })).status).toBe(404);
    // Only sockets reach a workspace.
    expect((await SELF.fetch(root, { headers: { cookie: owner.cookie } })).status).toBe(404);

    // The SDK's internal routing header is dropped: the socket lands in the workspace itself.
    const normal = await openSocket(workspaceId, owner.cookie);
    expect((await rpc(normal, "createProject", [{ key: "REAL", name: "Real" }])).success).toBe(
      true,
    );
    const routed = await openSocket(workspaceId, owner.cookie, {
      "x-cf-agents-subagent-url": `${root}/sub/workspace-agent/f1`,
    });
    const snap = await rpc(routed, "snapshot");
    expect((snap.result as Snapshot).projects.map((p) => p.key)).toEqual(["REAL"]);

    // The actor comes from the directory, never from the client.
    const reader = await devLogin(uniqueName("reader"));
    await env.DIRECTORY.prepare(
      "INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, 'readonly', ?)",
    )
      .bind(reader.userId, workspaceId, Date.now())
      .run();
    const spoof = encodeURIComponent(
      JSON.stringify({ userId: owner.userId, role: "admin", name: "x", avatarUrl: null }),
    );
    const spoofed = await openSocket(workspaceId, reader.cookie, { "x-quollo-actor": spoof });
    const write = await rpc(spoofed, "createProject", [{ key: "SPF", name: "Spoof" }]);
    expect(write.success).toBe(false);
    expect(write.error).toMatch(/readonly/);

    for (const s of [normal, routed, spoofed]) s.socket.close();
  });

  it("refuses sub-agent hops inside the Durable Object too", async () => {
    const { getAgentByName } = await import("agents");
    const stub = await getAgentByName(env.Workspace, uniqueName("ws"));
    const res = await stub.fetch(
      new Request(`${ORIGIN}/agents/workspace/x/sub/workspace-agent/f1`, {
        headers: { Upgrade: "websocket" },
      }),
    );
    // The SDK upgrades a refused hop only to close it, with 4000 + the hook's status.
    const socket = res.webSocket!;
    const closed = new Promise<number>((resolve) =>
      socket.addEventListener("close", (e) => resolve(e.code)),
    );
    socket.accept();
    expect(await closed).toBe(4404);
  });

  it("refuses MCP tokens without the mcp scope", async () => {
    const user = await devLogin(uniqueName("scopeless"));
    const token = await mcpToken(user.cookie, "offline_access");
    const res = await SELF.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
  });

  it("grants the mcp scope to clients that request no scope", async () => {
    const user = await devLogin(uniqueName("noscope"));
    const token = await mcpToken(user.cookie, "");
    const res = await SELF.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(200);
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
  /** The agent signs in as a normal user, then connects an MCP client as them. */
  let agent: { cookie: string; userId: string };
  let agentToken: string;
  beforeAll(async () => {
    agent = await devLogin("agent");
    agentToken = await mcpToken(agent.cookie);
  });

  const mcp = (body: unknown, token = agentToken) =>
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

  /** A workspace the agent belongs to, with one project. */
  async function agentWorkspace(projectKey: string) {
    const agentUser = { id: agent.userId };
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

  it("refuses oversized bodies, declared or streamed", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "x".repeat(2 * 1024 * 1024) });
    const send = (body: BodyInit) =>
      SELF.fetch("https://quollo.test/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${agentToken}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        body,
      });
    expect((await send(big)).status).toBe(413);
    // Chunked: no Content-Length, so only the stream cap stops it.
    const bytes = new TextEncoder().encode(big);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 64 * 1024) c.enqueue(bytes.slice(i, i + 64 * 1024));
        c.close();
      },
    });
    const res = await send(stream);
    expect(res.ok).toBe(false);
    await res.body?.cancel();
  });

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
      "create_project",
      "delete_issue",
      "get_issue",
      "import_issues",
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

  it("creates projects, and files into the only one when none is named", async () => {
    const ws = await createWorkspace(env.DIRECTORY, agent.userId, {
      slug: uniqueName("mcp"),
      name: "MCP",
    });
    const workspace = ws.slug;
    const none = await callTool("save_issue", { workspace, title: "Orphan" });
    expect(none.content[0]!.text).toMatch(/create_project/);

    const created = await call("create_project", { workspace, name: "Hod" });
    expect(created.project).toEqual({ key: "HOD", name: "Hod" });
    const dup = await callTool("create_project", { workspace, name: "Other", key: "hod" });
    expect(dup.isError).toBe(true);

    const saved = await call("save_issue", { workspace, title: "No project named" });
    expect(saved.issue.key).toBe("HOD-1");

    await call("create_project", { workspace, name: "Second", key: "SEC" });
    const ambiguous = await callTool("save_issue", { workspace, title: "Which?" });
    expect(ambiguous.content[0]!.text).toMatch(/Projects: HOD, SEC/);
  });

  it("imports issues with their parents, relations and comments", async () => {
    const workspace = await agentWorkspace("IMP");
    const issues = [
      { ref: "KIL-2", title: "Parent", labels: ["bug"] },
      {
        ref: "KIL-5",
        title: "Child",
        parent: "KIL-2",
        relations: [{ type: "blocks", ref: "KIL-2" }],
        comments: [{ author: "Dana", body: "Old note", createdAt: "2026-01-01T00:00:00Z" }],
      },
    ];
    const imported = await call("import_issues", { workspace, project: "IMP", issues });
    expect(imported).toEqual({
      issues: [
        { ref: "KIL-2", key: "IMP-2", created: true },
        { ref: "KIL-5", key: "IMP-5", created: true },
      ],
      unresolved: [],
    });
    const again = await call("import_issues", { workspace, project: "IMP", issues });
    expect(again.issues.map((i: { created: boolean }) => i.created)).toEqual([false, false]);

    const child = await call("get_issue", { workspace, issue: "IMP-5" });
    expect(child).toMatchObject({ parent: "IMP-2", labels: ["Migrated"], commentCount: 1 });
    expect(child.comments[0]).toEqual({
      author: "Dana",
      body: "Old note",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(child.relations).toEqual([
      { type: "blocks", issue: expect.objectContaining({ key: "IMP-2" }) },
    ]);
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
    expect(listed.labels.map((l: { name: string }) => l.name)).toEqual(["backend", "Bug"]);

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
