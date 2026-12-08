import { createContext, use, useEffect, useState, useSyncExternalStore } from "react";
import type { Me } from "../api";
import type { CreateDefaults } from "../components/create-issue";
import { WorkspaceSync } from "./workspace-sync";

/** One live sync per workspace id, kept while any component uses it. */
const cache = new Map<string, { sync: WorkspaceSync; refs: number }>();

export function useWorkspaceSync(workspaceId: string): WorkspaceSync {
  const [sync] = useState(() => {
    const hit = cache.get(workspaceId);
    if (hit) return hit.sync;
    const entry = { sync: new WorkspaceSync(workspaceId), refs: 0 };
    cache.set(workspaceId, entry);
    return entry.sync;
  });
  useEffect(() => {
    const entry = cache.get(workspaceId);
    if (!entry) return;
    entry.refs++;
    return () => {
      entry.refs--;
      // Defer so a quick remount (StrictMode, route change) reuses the connection.
      setTimeout(() => {
        if (entry.refs === 0 && cache.get(workspaceId) === entry) {
          cache.delete(workspaceId);
          entry.sync.close();
        }
      }, 1000);
    };
  }, [workspaceId]);
  return sync;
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
  /** Opens the create-issue dialog, optionally prefilled. */
  openCreate: (defaults?: CreateDefaults) => void;
  openPalette: () => void;
};

export const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function useWorkspace(): WorkspaceContextValue {
  const ctx = use(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace outside a workspace route");
  return ctx;
}
