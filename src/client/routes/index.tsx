import { Link, createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { ArrowRight, LogOut } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { z } from "zod";
import { suggestSlug } from "../../shared/model";
import { api } from "../api";
import { WorkspaceMark } from "../components/sidebar";
import { Button, Input, cx } from "../components/ui";

export const Route = createFileRoute("/")({
  // `next`: where to go once signed in, e.g. back to an MCP client's /authorize request.
  // `pick`: stay on this page (switching or creating a workspace) instead of opening the only one.
  validateSearch: z.object({ next: z.string().optional(), pick: z.boolean().optional() }),
  beforeLoad: ({ context, search }) => {
    const only = context.me?.workspaces.length === 1 ? context.me.workspaces[0] : undefined;
    if (only && !search.next && !search.pick)
      throw redirect({ to: "/$ws", params: { ws: only.slug } });
  },
  component: Home,
});

/** A same-origin path, or null (guards against open redirects). Mirrors the server's check. */
function safeNext(next: string | undefined): string | null {
  if (!next || !next.startsWith("/")) return null;
  // Parse like the browser will (tabs and newlines dropped, `\` read as `/`).
  let url: URL;
  try {
    url = new URL(next, window.location.origin);
  } catch {
    return null;
  }
  const path = url.pathname + url.search + url.hash;
  if (url.origin !== window.location.origin || path.startsWith("//")) return null;
  return path;
}

type Providers = { github: boolean; google: boolean; devLogin: boolean };

function Home() {
  const { me } = Route.useRouteContext();
  const next = safeNext(Route.useSearch().next);
  const router = useRouter();
  const [providers, setProviders] = useState<Providers | null>(null);
  const [name, setName] = useState("");
  const [wsName, setWsName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    setBusy(true);
    try {
      await fn();
      await router.invalidate();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Empty for a name with too few letters or digits to make a URL from.
  const slug = suggestSlug(wsName) ?? "";
  const available = useSlugAvailable(slug);

  useEffect(() => {
    // Server-handled pages (like /authorize) need a full navigation, not a router one.
    if (me && next) window.location.assign(next);
  }, [me, next]);

  useEffect(() => {
    if (me) return;
    api.authProviders().then(setProviders, (e: Error) => setError(e.message));
  }, [me]);

  if (me && next) return <Shell>{null}</Shell>;

  if (!me) {
    const query = next ? `?next=${encodeURIComponent(next)}` : "";
    const none = providers && !providers.github && !providers.google && !providers.devLogin;
    return (
      <Shell>
        <div className="flex flex-col gap-1 text-center">
          <h1 className="text-[17px] font-semibold">Sign in to quollo</h1>
          {none && <p className="text-[13px] text-muted">No sign-in method is configured.</p>}
        </div>
        {(providers?.github || providers?.google) && (
          <div className="flex flex-col gap-2">
            {providers.github && (
              <a
                href={`/auth/github${query}`}
                className="flex h-9 items-center justify-center rounded-md border border-line bg-raised text-[13px] font-medium hover:bg-hover"
              >
                Continue with GitHub
              </a>
            )}
            {providers.google && (
              <a
                href={`/auth/google${query}`}
                className="flex h-9 items-center justify-center rounded-md border border-line bg-raised text-[13px] font-medium hover:bg-hover"
              >
                Continue with Google
              </a>
            )}
          </div>
        )}
        {providers?.devLogin && (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => api.devLogin(name));
            }}
          >
            <Input
              autoFocus
              placeholder="Your name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-9"
            />
            <Button type="submit" variant="primary" className="h-9" disabled={!name.trim() || busy}>
              Continue
            </Button>
          </form>
        )}
        {error && <p className="text-center text-[13px] text-red-400">{error}</p>}
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="flex flex-col gap-1 text-center">
        <h1 className="text-[17px] font-semibold">Welcome back, {me.user.name}</h1>
        <p className="text-[13px] text-muted">
          {me.workspaces.length ? "Pick a workspace, or create another." : "Create a workspace."}
        </p>
      </div>
      {me.workspaces.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-line bg-raised">
          {me.workspaces.map((w) => (
            <Link
              key={w.workspaceId}
              to="/$ws"
              params={{ ws: w.slug }}
              className="group flex items-center gap-3 border-b border-line px-3 py-2.5 last:border-b-0 hover:bg-hover"
            >
              <WorkspaceMark name={w.name} />
              <div className="flex-1 leading-tight">
                <div className="text-[13px] font-medium">{w.name}</div>
                <div className="text-[11px] text-faint">
                  /{w.slug} · {w.role}
                </div>
              </div>
              <ArrowRight className="size-4 text-faint transition group-hover:translate-x-0.5 group-hover:text-fg" />
            </Link>
          ))}
        </div>
      )}
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const w = await api.createWorkspace(wsName, slug);
            await router.invalidate();
            await router.navigate({ to: "/$ws", params: { ws: w.slug } });
          });
        }}
      >
        <div className="flex gap-2">
          <Input
            placeholder="New workspace name"
            value={wsName}
            onChange={(e) => setWsName(e.target.value)}
            className="h-9"
          />
          <Button type="submit" className="h-9" disabled={!slug || available === false || busy}>
            Create
          </Button>
        </div>
        {wsName.trim() && !slug && (
          <p className="text-[11px] text-red-400">
            Use at least two letters or digits: the name gives the workspace its URL.
          </p>
        )}
        {slug && (
          <p className={cx("text-[11px]", available === false ? "text-red-400" : "text-faint")}>
            {available === false
              ? `/${slug} is taken: try another name`
              : `URL: /${slug}${available ? " · available" : ""}`}
          </p>
        )}
      </form>
      {error && <p className="text-center text-[13px] text-red-400">{error}</p>}
      <button
        type="button"
        className="mx-auto flex items-center gap-1.5 text-[12px] text-faint hover:text-fg"
        onClick={() => void run(api.logout)}
      >
        <LogOut className="size-3.5" /> Sign out
      </button>
    </Shell>
  );
}

/** Whether `slug` is free, checked shortly after typing stops; undefined while unknown. */
function useSlugAvailable(slug: string): boolean | undefined {
  const [result, setResult] = useState<{ slug: string; available: boolean } | null>(null);
  useEffect(() => {
    if (!slug) return;
    let stale = false;
    const timer = setTimeout(() => {
      api
        .slugAvailable(slug)
        .then((available) => !stale && setResult({ slug, available }))
        .catch(() => {});
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [slug]);
  return result?.slug === slug ? result.available : undefined;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-panel p-6">
      <div className="flex w-full max-w-sm flex-col gap-5">
        {/* The mark's highlights are the paper showing through, so on dark it sits on a paper tile. */}
        <img
          src="/mark-light.svg"
          alt="quollo"
          className="mx-auto size-20 dark:rounded-2xl dark:bg-[#F5F3EF] dark:p-1.5"
        />
        {children}
      </div>
    </div>
  );
}
