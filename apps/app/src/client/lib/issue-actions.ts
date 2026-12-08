import type { Issue, Priority, Project, Status } from "../../shared/model";
import { reportFailure } from "../components/toast";
import type { WorkspaceSync } from "../sync/workspace-sync";

/** Optimistic update; a server rejection rolls the row back and shows a toast. */
export function updateIssue(sync: WorkspaceSync, id: string, patch: Partial<Issue>) {
  reportFailure(sync.issues.update(id, (draft) => void Object.assign(draft, patch)));
}

export type NewIssue = {
  project: Project;
  title: string;
  description?: string;
  status?: Status;
  priority?: Priority;
  assigneeId?: string | null;
  parentId?: string | null;
  dueDate?: string | null;
};

/** Optimistic insert. The row shows a placeholder key ("QUO-…") until the server assigns the number. */
export function createIssue(sync: WorkspaceSync, meId: string, input: NewIssue): string {
  const id = crypto.randomUUID();
  const now = Date.now();
  const status = input.status ?? (input.project.backlogEnabled ? "backlog" : "todo");
  reportFailure(
    sync.issues.insert({
      id,
      projectId: input.project.id,
      number: 0,
      key: `${input.project.key}-…`,
      title: input.title.trim(),
      description: input.description ?? "",
      status,
      priority: input.priority ?? 0,
      assigneeId: input.assigneeId ?? null,
      parentId: input.parentId ?? null,
      dueDate: input.dueDate ?? null,
      createdBy: meId,
      createdAt: now,
      updatedAt: now,
    }),
  );
  return id;
}
