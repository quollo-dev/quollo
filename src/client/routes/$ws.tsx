import { Link, Outlet, createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { DEMO_SLUG } from "../../shared/model";
import { api } from "../api";
import { CommandPalette } from "../components/command-palette";
import { ConnectAgentDialog, ConnectBanner } from "../components/connect-agent";
import { CreateIssueDialog, type CreateDefaults } from "../components/create-issue";
import { DemoBanner } from "../components/demo-banner";
import { NewProjectDialog } from "../components/new-project";
import { Sidebar } from "../components/sidebar";
import { useHotkey } from "../lib/hotkeys";
import { WorkspaceContext, useConnectionStatus, useWorkspaceSync } from "../sync/use-workspace";

export const Route = createFileRoute("/$ws")({
  beforeLoad: async ({ context, params, location }) => {
    const onDemo = params.ws === DEMO_SLUG;
    const me = context.me ?? (onDemo ? await api.startDemo() : null);
    // Signed out (e.g. logged out in another tab): sign in, then come back here.
    if (!me || (me.demo && !onDemo)) throw redirect({ to: "/", search: { next: location.href } });
    const workspace = me.workspaces.find((w) => w.slug === params.ws);
    // Signed in, the demo link has nothing to show: they have the real thing.
    if (!workspace) throw onDemo ? redirect({ to: "/" }) : notFound();
    return { workspace, workspaces: me.workspaces, user: me.user, demo: !!me.demo };
  },
  component: WorkspaceLayout,
  notFoundComponent: () => (
    <div className="flex h-full items-center justify-center text-[13px] text-muted">
      Workspace not found.&nbsp;
      <Link to="/" className="text-accent hover:underline">
        Go home
      </Link>
    </div>
  ),
});

function WorkspaceLayout() {
  const { workspace, workspaces, user, demo } = Route.useRouteContext();
  const sync = useWorkspaceSync(workspace.workspaceId, user.id);
  const connection = useConnectionStatus(sync);
  const [create, setCreate] = useState<CreateDefaults | null>(null);
  const [palette, setPalette] = useState(false);
  const [newProject, setNewProject] = useState(false);
  const [connect, setConnect] = useState(false);
  const canWrite = workspace.role !== "readonly";
  const modalOpen = create !== null || palette || newProject || connect;

  useHotkey("mod+k", () => setPalette((p) => !p));
  useHotkey("c", () => canWrite && setCreate({}), !modalOpen);
  useHotkey("/", () => setPalette(true), !modalOpen);

  // Removed while connected: the sync has already dropped every row.
  if (connection === "revoked") {
    return (
      <div className="flex h-full items-center justify-center text-[13px] text-muted">
        You no longer have access to {workspace.name}.&nbsp;
        {/* `pick`: the stored /api/me may still list this as the only workspace, and redirect back. */}
        <Link to="/" search={{ pick: true }} className="text-accent hover:underline">
          Go home
        </Link>
      </div>
    );
  }

  return (
    <WorkspaceContext
      value={{
        sync,
        workspace,
        workspaces,
        me: user,
        demo,
        openCreate: (d) => canWrite && setCreate(d ?? {}),
        openPalette: () => setPalette(true),
        openNewProject: () => workspace.role === "admin" && setNewProject(true),
        openConnect: () => setConnect(true),
      }}
    >
      <div className="flex h-full flex-col">
        {demo ? <DemoBanner /> : <ConnectBanner onConnect={() => setConnect(true)} />}
        <div className="flex min-h-0 flex-1">
          <Sidebar />
          <main className="my-2 mr-2 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-canvas">
            <Outlet />
          </main>
        </div>
      </div>
      {create && <CreateIssueDialog defaults={create} onClose={() => setCreate(null)} />}
      {palette && (
        <CommandPalette
          onClose={() => setPalette(false)}
          onCreate={() => canWrite && setCreate({})}
          onConnect={() => setConnect(true)}
        />
      )}
      {newProject && <NewProjectDialog onClose={() => setNewProject(false)} />}
      {connect && <ConnectAgentDialog onClose={() => setConnect(false)} />}
    </WorkspaceContext>
  );
}
