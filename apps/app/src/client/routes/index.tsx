import { Link, createFileRoute, useRouter } from "@tanstack/react-router";
import { ArrowRight, LogOut } from "lucide-react";
import { type ReactNode, useState } from "react";
import { api } from "../api";
import { WorkspaceMark } from "../components/sidebar";
import { Button, Input } from "../components/ui";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  const { me } = Route.useRouteContext();
  const router = useRouter();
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

  const slug = wsName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  if (!me) {
    return (
      <Shell>
        <div className="flex flex-col gap-1 text-center">
          <h1 className="text-[17px] font-semibold">Sign in to quollo</h1>
          <p className="text-[13px] text-muted">Dev login. GitHub and Google sign-in are coming.</p>
        </div>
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
        {error && <p className="text-center text-[13px] text-red-400">{error}</p>}
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="flex flex-col gap-1 text-center">
        <h1 className="text-[17px] font-semibold">Welcome back, {me.user.name}</h1>
        <p className="text-[13px] text-muted">
          {me.workspaces.length ? "Pick a workspace to continue." : "Create your first workspace."}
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
          <Button type="submit" className="h-9" disabled={slug.length < 2 || busy}>
            Create
          </Button>
        </div>
        {slug && <p className="text-[11px] text-faint">URL: /{slug}</p>}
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

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-panel p-6">
      <div className="flex w-full max-w-sm flex-col gap-5">
        <div className="mx-auto flex size-10 items-center justify-center rounded-xl bg-accent text-lg font-bold text-white">
          q
        </div>
        {children}
      </div>
    </div>
  );
}
