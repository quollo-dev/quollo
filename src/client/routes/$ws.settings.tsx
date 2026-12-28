import { createFileRoute, redirect } from "@tanstack/react-router";
import { AccountSection } from "../components/settings/account";
import { AgentsSection } from "../components/settings/agents";
import { LabelsSection } from "../components/settings/labels";
import { MembersSection } from "../components/settings/members";
import { ProjectsSection } from "../components/settings/projects";
import { WorkspaceSection } from "../components/settings/workspace";
import { useWorkspace } from "../sync/use-workspace";

export const Route = createFileRoute("/$ws/settings")({
  beforeLoad: ({ context, params }) => {
    // A demo has no account behind it: no members to invite, no agents, nothing to keep.
    if (context.demo) throw redirect({ to: "/$ws", params });
  },
  component: Settings,
});

function Settings() {
  const { workspace } = useWorkspace();
  const isAdmin = workspace.role === "admin";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center border-b border-line px-4 max-md:h-13">
        <h1 className="text-[14px] font-semibold max-md:text-[17px]">Settings</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Keyed: switching workspace starts every section over. */}
        <div
          key={workspace.workspaceId}
          className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-6 py-8 max-md:px-4 max-md:py-5"
        >
          <AccountSection />
          {/* Keyed: a new role changes what the server lists. */}
          <MembersSection key={workspace.role} />
          {isAdmin && <ProjectsSection />}
          {isAdmin && <LabelsSection />}
          <AgentsSection />
          {isAdmin && <WorkspaceSection />}
        </div>
      </div>
    </div>
  );
}
