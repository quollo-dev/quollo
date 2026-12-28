import { SELF, env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it, vi } from "vitest";
import { DEMO_SLUG, type Snapshot, STATUSES, workspaceSlugSchema } from "../src/shared/model";
import { createDemoCookie } from "../src/worker/auth";
import { DEMO_ACTOR, DEMO_DELETE_GRACE_MS, DEMO_TTL_MS } from "../src/worker/demo";
import type { WorkspaceAgent } from "../src/worker/workspace";
import { uniqueName } from "./helpers";

const ORIGIN = "https://quollo.test";

const postDemo = (headers: Record<string, string> = {}) =>
  SELF.fetch(`${ORIGIN}/api/demo`, {
    method: "POST",
    headers: { origin: ORIGIN, "cf-connecting-ip": uniqueName("ip"), ...headers },
  });

type Me = { user: { id: string }; workspaces: { workspaceId: string }[]; demo?: boolean };

async function startDemo() {
  const res = await postDemo();
  expect(res.status).toBe(200);
  const me = await res.json<Me>();
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  return { me, cookie, workspaceId: me.workspaces[0]!.workspaceId };
}

async function devLogin() {
  const res = await SELF.fetch(`${ORIGIN}/api/dev-login`, {
    method: "POST",
    body: JSON.stringify({ name: uniqueName("real") }),
    headers: { "content-type": "application/json", "cf-connecting-ip": uniqueName("ip") },
  });
  const { user } = await res.json<{ user: { id: string } }>();
  return { userId: user.id, cookie: res.headers.get("set-cookie")!.split(";")[0]! };
}

const getMe = (cookie: string) => SELF.fetch(`${ORIGIN}/api/me`, { headers: { cookie } });

const connect = (workspaceId: string, cookie: string) =>
  SELF.fetch(`${ORIGIN}/agents/workspace/${workspaceId}`, {
    headers: { Upgrade: "websocket", cookie },
  });

/** One RPC over a fresh socket. */
async function call<T>(workspaceId: string, cookie: string, method: string, args: unknown[]) {
  const socket = (await connect(workspaceId, cookie)).webSocket!;
  const reply = new Promise<{ success: boolean; result: T }>((resolve) =>
    socket.addEventListener("message", (e) => {
      const msg = JSON.parse(e.data as string);
      if (msg.type === "rpc") resolve(msg);
    }),
  );
  socket.accept();
  socket.send(JSON.stringify({ type: "rpc", id: "1", method, args }));
  const { success, result } = await reply;
  expect(success).toBe(true);
  socket.close();
  return result;
}

describe("demo", () => {
  it("gives a visitor a filled workspace they can change, and the same one next time", async () => {
    const { me, cookie, workspaceId } = await startDemo();
    expect(me).toMatchObject({ demo: true, user: { id: DEMO_ACTOR.userId } });
    expect(await (await getMe(cookie)).json()).toEqual(me);
    expect(await (await postDemo({ cookie })).json()).toEqual(me);

    const snap = await call<Snapshot>(workspaceId, cookie, "snapshot", []);
    expect(new Set(snap.issues.map((i) => i.status))).toEqual(new Set(STATUSES));
    expect(snap.issues.some((i) => i.assigneeId === DEMO_ACTOR.userId)).toBe(true);
    expect(snap.issues.filter((i) => i.parentId)).toHaveLength(3);
    expect(snap.relations).toHaveLength(1);
    expect(snap.members).toHaveLength(4);
    for (const i of snap.issues) expect(i.createdAt).toBeLessThan(Date.now());

    const { issue } = await call<{ issue: { createdBy: string } }>(
      workspaceId,
      cookie,
      "createIssue",
      [{ projectId: snap.projects[0]!.id, title: "Mine" }],
    );
    expect(issue.createdBy).toBe(DEMO_ACTOR.userId);
  });

  it("opens only the visitor's own demo", async () => {
    const mine = await startDemo();
    const other = await startDemo();
    const real = await devLogin();
    const { workspaces } = await (await getMe(real.cookie)).json<Me>();
    expect((await connect(other.workspaceId, mine.cookie)).status).toBe(403);
    expect((await connect(workspaces[0]!.workspaceId, mine.cookie)).status).toBe(403);
    expect((await connect(mine.workspaceId, real.cookie)).status).toBe(403);
  });

  it("refuses tampered and expired cookies, and never takes one for a session", async () => {
    const mine = await startDemo();
    const other = await startDemo();
    const real = await devLogin();
    const value = mine.cookie.slice(mine.cookie.indexOf("=") + 1);
    const expired = await createDemoCookie(
      "test-secret",
      { workspaceId: mine.workspaceId, expiresAt: Date.now() - 1 },
      true,
    );
    for (const cookie of [
      mine.cookie.replace(mine.workspaceId, other.workspaceId),
      expired.split(";")[0]!,
      `__Host-quollo_session=${value}`,
      `__Host-quollo_demo=${real.cookie.slice(real.cookie.indexOf("=") + 1)}`,
    ]) {
      expect((await getMe(cookie)).status).toBe(401);
      expect((await connect(mine.workspaceId, cookie)).status).toBe(401);
    }
  });

  it("reaches nothing that needs an account", async () => {
    const { cookie } = await startDemo();
    const create = await SELF.fetch(`${ORIGIN}/api/workspaces`, {
      method: "POST",
      body: JSON.stringify({ name: "Nope", slug: uniqueName("nope") }),
      headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    });
    expect(create.status).toBe(401);

    const reg = await SELF.fetch(`${ORIGIN}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": uniqueName("ip") },
      body: JSON.stringify({
        client_name: "Test agent",
        redirect_uris: ["http://localhost:9/cb"],
        token_endpoint_auth_method: "none",
      }),
    });
    const { client_id } = await reg.json<{ client_id: string }>();
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: "http://localhost:9/cb",
      scope: "mcp",
      state: "xyz",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      resource: `${ORIGIN}/mcp`,
    });
    const consent = await SELF.fetch(`${ORIGIN}/authorize?${query}`, {
      headers: { cookie },
      redirect: "manual",
    });
    expect(consent.status).toBe(302);
    expect(consent.headers.get("location")).toMatch(/^https:\/\/quollo\.test\/\?next=/);
  });

  it("lets a real session win over a demo", async () => {
    const demo = await startDemo();
    const real = await devLogin();
    const me = await (await getMe(`${demo.cookie}; ${real.cookie}`)).json<Me>();
    expect(me.user.id).toBe(real.userId);
    expect(me.demo).toBeUndefined();
  });

  it("deletes itself after a day", async () => {
    const { workspaceId } = await startDemo();
    const stub = await getAgentByName(env.Workspace, workspaceId);
    const alarm = await runInDurableObject(stub, (_i: WorkspaceAgent, state) =>
      state.storage.getAlarm(),
    );
    // After the cookie has stopped working, never before.
    const cookieEnds = Date.now() + DEMO_TTL_MS;
    expect(alarm!).toBeGreaterThan(cookieEnds);
    expect(alarm!).toBeLessThan(cookieEnds + 2 * DEMO_DELETE_GRACE_MS);

    vi.useFakeTimers({ now: alarm! + 1000, toFake: ["Date"] });
    try {
      // The object aborts itself once it is empty, which may fail the call that ran the alarm.
      await runDurableObjectAlarm(stub).catch(() => {});
    } finally {
      vi.useRealTimers();
    }
    const tables = await runInDurableObject(
      env.Workspace.get(env.Workspace.idFromName(workspaceId)),
      (_i: WorkspaceAgent, state) =>
        state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'issues'").toArray(),
    );
    expect(tables).toEqual([]);
  });

  it("limits new demos per address, but not returning visitors", async () => {
    const { cookie } = await startDemo();
    const from = { "cf-connecting-ip": uniqueName("ip") };
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await postDemo(from)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect((await postDemo({ ...from, cookie })).status).toBe(200);
  });

  it("keeps its URL from being taken", () => {
    expect(workspaceSlugSchema.safeParse(DEMO_SLUG).success).toBe(false);
  });
});
