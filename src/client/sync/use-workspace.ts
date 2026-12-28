import { eq } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import { createContext, use, useEffect, useSyncExternalStore } from "react";
import type { Me } from "../api";
import type { CreateDefaults } from "../components/create-issue";
import type { useAgents } from "./use-agents";
import { WorkspaceSync } from "./workspace-sync";

/** One live sync per user and workspace, kept while any component uses it. */
const cache = new Map<string, { sync: WorkspaceSync; refs: number }>();

export function useWorkspaceSync(workspaceId: string, userId: string): WorkspaceSync {
  const id = `${userId}:${workspaceId}`;
  // Looked up on every render, not kept in state: switching workspace (or user) keeps this
  // component mounted, and must move to the new sync rather than keep the old one.
  let entry = cache.get(id);
  if (!entry) {
    entry = { sync: new WorkspaceSync(workspaceId, userId), refs: 0 };
    cache.set(id, entry);
  }
  const sync = entry.sync;
  useEffect(() => {
    const held = cache.get(id);
    if (!held) return;
    held.refs++;
    return () => {
      held.refs--;
      // Defer so a quick remount (StrictMode, route change) reuses the connection.
      setTimeout(() => {
        if (held.refs === 0 && cache.get(id) === held) {
          cache.delete(id);
          held.sync.close();
        }
      }, 1000);
    };
  }, [id]);
  return sync;
}

/** One issue's comments, oldest first: cached ones at once, then refreshed from the server. */
export function useIssueComments(sync: WorkspaceSync, issueId: string | undefined) {
  useEffect(() => {
    if (issueId) void sync.loadComments(issueId);
  }, [sync, issueId]);
  const { data = [] } = useLiveQuery({
    query: (q) =>
      issueId
        ? q
            .from({ c: sync.comments })
            .where(({ c }) => eq(c.issueId, issueId))
            .orderBy(({ c }) => c.createdAt)
        : undefined,
  });
  return data;
}

/** Whether the sync has caught up with the server since it last connected. */
export function useCaughtUp(sync: WorkspaceSync) {
  return useSyncExternalStore(
    (fn) => sync.onStatus(fn),
    () => sync.caughtUp,
  );
}

export function useConnectionStatus(sync: WorkspaceSync) {
  return useSyncExternalStore(
    (fn) => sync.onStatus(fn),
    () => sync.status,
  );
}

export type WorkspaceContextValue = {
  sync: WorkspaceSync;
  workspace: Me["workspaces"][number];
  workspaces: Me["workspaces"];
  me: Me["user"];
  /** This is a visitor's demo, not a real workspace. */
  demo: boolean;
  /** Opens the create-issue dialog, optionally prefilled. */
  openCreate: (defaults?: CreateDefaults) => void;
  openPalette: () => void;
  /** Opens the new-project dialog (admins only). */
  openNewProject: () => void;
  /** Opens the "Connect your agent" dialog. */
  openConnect: () => void;
  /** The user's connected agents. Never loaded in a demo. */
  agents: ReturnType<typeof useAgents>;
};

export const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function useWorkspace(): WorkspaceContextValue {
  const ctx = use(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace outside a workspace route");
  return ctx;
}
