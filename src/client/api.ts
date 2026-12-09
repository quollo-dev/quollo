import type { Role } from "../shared/model";
import { clearAllCaches, pruneCaches } from "./sync/local-cache";

export type Me = {
  user: { id: string; name: string; avatarUrl: string | null };
  workspaces: { workspaceId: string; slug: string; name: string; role: Role }[];
  devLogin: boolean;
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
 * revalidates in the background (see `onMeChange`).
 */
const ME_KEY = "quollo:me";
let meCache: Promise<Me | null> | null = null;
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
    if (me) localStorage.setItem(ME_KEY, JSON.stringify(me));
    else localStorage.removeItem(ME_KEY);
  } catch {}
}

function fetchMe(): Promise<Me | null> {
  const gen = meGeneration;
  return request<Me>("/api/me").then(
    (me) => {
      if (gen === meGeneration) storeMe(me);
      // Drop cached workspaces this user is no longer a member of.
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

export const api = {
  /** null when signed out. Instant on a returning visit (stored copy, revalidated). */
  me: () => {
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
  },
  /**
   * Re-ask the server now (e.g. a workspace socket keeps failing: maybe we were removed).
   * Prunes caches of workspaces we left, and fires `onMeChange` if anything changed.
   */
  refreshMe: () => revalidateMe(storedMe()),
  /** Called when the server's answer differs from the stored one (e.g. invalidate the router). */
  onMeChange: (fn: () => void) => {
    meListeners.add(fn);
    return () => void meListeners.delete(fn);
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
};
