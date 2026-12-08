import type { Role } from "../shared/model";

export type Me = {
  user: { id: string; name: string; avatarUrl: string | null };
  workspaces: { workspaceId: string; slug: string; name: string; role: Role }[];
  devLogin: boolean;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw Object.assign(new Error(body.error ?? res.statusText), { status: res.status });
  return body;
}

/** /api/me is fetched once and reused across navigations; mutations below reset it. */
let meCache: Promise<Me | null> | null = null;
const resetMe = <T>(p: Promise<T>) => p.finally(() => (meCache = null));

export const api = {
  /** null when signed out. */
  me: () =>
    (meCache ??= request<Me>("/api/me").catch((e: Error & { status?: number }) => {
      meCache = null;
      if (e.status === 401) return null;
      throw e;
    })),
  devLogin: (name: string) =>
    resetMe(request("/api/dev-login", { method: "POST", body: JSON.stringify({ name }) })),
  logout: () => resetMe(request("/api/logout", { method: "POST" })),
  createWorkspace: (name: string, slug: string) =>
    resetMe(
      request<Me["workspaces"][number]>("/api/workspaces", {
        method: "POST",
        body: JSON.stringify({ name, slug }),
      }),
    ),
};
