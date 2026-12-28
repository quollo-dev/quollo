import type {
  ConnectedAgent,
  Invite,
  InviteHours,
  InvitePreview,
  MemberWithRole,
  Role,
} from "../shared/model";
import { clearAllCaches, pruneCaches } from "./sync/local-cache";

export type Me = {
  user: { id: string; name: string; avatarUrl: string | null };
  workspaces: { workspaceId: string; slug: string; name: string; role: Role }[];
  devLogin: boolean;
  /** A visitor trying the demo: a made-up user with no account. */
  demo?: boolean;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  const res = await fetch(path, { ...init, headers });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw Object.assign(new Error(body.error ?? res.statusText), { status: res.status });
  return body;
}

/**
 * /api/me is fetched once and reused across navigations; mutations below reset it.
 * The last answer is also kept in localStorage, so a returning visit renders at once and
 * revalidates in the background (see `onMeChange`). Never a demo's: signing in would then still
 * render the demo first.
 */
const ME_KEY = "quollo:me";
let meCache: Promise<Me | null> | null = null;
/** The last answer `api.me` gave, so what the app is rendering: kept when a mutation resets the rest. */
let shownMe: Me | null = null;
/** Bumped by every reset, so an answer fetched before a mutation is not stored after it. */
let meGeneration = 0;
const meListeners = new Set<() => void>();

function storedMe(): Me | null {
  try {
    const raw = localStorage.getItem(ME_KEY);
    return raw ? (JSON.parse(raw) as Me) : null;
  } catch {
    return null;
  }
}

function storeMe(me: Me | null) {
  try {
    if (me && !me.demo) localStorage.setItem(ME_KEY, JSON.stringify(me));
    else localStorage.removeItem(ME_KEY);
  } catch {}
}

function fetchMe(): Promise<Me | null> {
  const gen = meGeneration;
  return request<Me>("/api/me").then(
    (me) => {
      if (gen === meGeneration) storeMe(me);
      // Drop every cached workspace this user is not (or no longer) a member of.
      void pruneCaches(
        me.user.id,
        me.workspaces.map((w) => w.workspaceId),
      );
      return me;
    },
    (e: Error & { status?: number }) => {
      if (e.status !== 401) throw e;
      storeMe(null);
      void clearAllCaches();
      return null;
    },
  );
}

/** Ask the server; if the answer differs from the stored one we rendered with, tell listeners. */
function revalidateMe(stale: Me | null) {
  const gen = meGeneration;
  void (async () => {
    let fresh: Me | null;
    try {
      fresh = await fetchMe();
    } catch {
      return; // offline or server trouble: keep rendering what we have
    }
    // A mutation reset the cache meanwhile: this answer predates it, so drop it.
    if (gen !== meGeneration) return;
    if (JSON.stringify(fresh) === JSON.stringify(stale)) return;
    meCache = Promise.resolve(fresh);
    for (const fn of meListeners) fn();
  })();
}

const resetMe = <T>(p: Promise<T>) =>
  p.finally(() => {
    meGeneration++;
    meCache = null;
    storeMe(null);
  });

function loadMe(): Promise<Me | null> {
  if (meCache) return meCache;
  const stored = storedMe();
  if (stored) {
    meCache = Promise.resolve(stored);
    revalidateMe(stored);
    return meCache;
  }
  return (meCache = fetchMe().catch((e) => {
    meCache = null;
    throw e;
  }));
}

const send = <T = { ok: true }>(method: string, path: string, body?: unknown) =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  /** null when signed out. Instant on a returning visit (stored copy, revalidated). */
  me: async (): Promise<Me | null> => (shownMe = await loadMe()),
  /**
   * Re-ask the server now (e.g. a workspace socket keeps failing: maybe we were removed).
   * Prunes caches of workspaces we left, and fires `onMeChange` if anything changed.
   */
  refreshMe: () => revalidateMe(shownMe),
  /** Called when the server's answer differs from the stored one (e.g. invalidate the router). */
  onMeChange: (fn: () => void) => {
    meListeners.add(fn);
    return () => void meListeners.delete(fn);
  },
  /** Opens this visitor's demo, creating it on the first call. For signed-out visitors. */
  startDemo: async (): Promise<Me> => {
    const me = await request<Me>("/api/demo", { method: "POST" });
    meGeneration++;
    meCache = Promise.resolve(me);
    shownMe = me;
    return me;
  },
  /** Sign-in options. Works signed out. */
  authProviders: () =>
    request<{ github: boolean; google: boolean; devLogin: boolean }>("/api/auth/providers"),
  devLogin: (name: string) =>
    resetMe(request("/api/dev-login", { method: "POST", body: JSON.stringify({ name }) })),
  /** Also forgets every locally cached workspace, so a shared computer keeps no data. */
  logout: () =>
    resetMe(request("/api/logout", { method: "POST" })).finally(() => void clearAllCaches()),
  slugAvailable: (slug: string) =>
    request<{ available: boolean }>(
      `/api/workspaces/available?slug=${encodeURIComponent(slug)}`,
    ).then((r) => r.available),
  createWorkspace: (name: string, slug: string) =>
    resetMe(
      request<Me["workspaces"][number]>("/api/workspaces", {
        method: "POST",
        body: JSON.stringify({ name, slug }),
      }),
    ),
  renameWorkspace: (id: string, name: string) =>
    resetMe(send("PATCH", `/api/workspaces/${id}`, { name })),
  deleteWorkspace: (id: string) => resetMe(send("DELETE", `/api/workspaces/${id}`)),

  /** `invites` is empty for anyone but admins. */
  members: (id: string) =>
    request<{ members: MemberWithRole[]; invites: Invite[] }>(`/api/workspaces/${id}/members`),
  // Both may be about the signed-in user, whose own role /api/me holds.
  setRole: (id: string, userId: string, role: Role) =>
    resetMe(send("PATCH", `/api/workspaces/${id}/members/${userId}`, { role })),
  removeMember: (id: string, userId: string) =>
    resetMe(send("DELETE", `/api/workspaces/${id}/members/${userId}`)),

  createInvite: (id: string, role: Role, hours: InviteHours) =>
    send<Invite>("POST", `/api/workspaces/${id}/invites`, { role, hours }),
  revokeInvite: (id: string, token: string) =>
    send("DELETE", `/api/workspaces/${id}/invites/${token}`),
  invite: (token: string) => request<InvitePreview>(`/api/invites/${encodeURIComponent(token)}`),
  acceptInvite: (token: string) =>
    resetMe(send<Me["workspaces"][number]>("POST", `/api/invites/${encodeURIComponent(token)}`)),

  /** The MCP clients connected as the signed-in user. */
  agents: () => request<{ agents: ConnectedAgent[] }>("/api/agents").then((r) => r.agents),
  disconnectAgent: (id: string) => send("DELETE", `/api/agents/${id}`),
};
