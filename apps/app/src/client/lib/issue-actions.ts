import {
  type Issue,
  type Priority,
  type Project,
  type Relation,
  type Status,
  relationId,
} from "../../shared/model";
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
  labelIds?: string[];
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
      labelIds: input.labelIds ?? [],
      createdBy: meId,
      createdAt: now,
      updatedAt: now,
    }),
  );
  return id;
}

/** Optimistic hard delete; a server rejection brings the row back with a toast. */
export function deleteIssue(sync: WorkspaceSync, id: string) {
  reportFailure(sync.issues.delete(id));
}

/** Adds or removes one label, applied to the latest row so quick toggles don't clobber each other. */
export function toggleLabel(sync: WorkspaceSync, issueId: string, labelId: string) {
  reportFailure(
    sync.issues.update(issueId, (draft) => {
      draft.labelIds = draft.labelIds.includes(labelId)
        ? draft.labelIds.filter((l) => l !== labelId)
        : [...draft.labelIds, labelId];
    }),
  );
}

/** Stores a relation phrased from `issueId`'s side ("blocked by X" is stored as "X blocks"). */
export function addRelation(
  sync: WorkspaceSync,
  issueId: string,
  kind: "blocks" | "blocked_by" | "related" | "duplicate_of",
  otherId: string,
) {
  const type = kind === "blocked_by" ? "blocks" : kind === "duplicate_of" ? "duplicate" : kind;
  const [fromId, toId] = kind === "blocked_by" ? [otherId, issueId] : [issueId, otherId];
  reportFailure(sync.relations.insert({ id: relationId(fromId, type, toId), fromId, toId, type }));
}

export function removeRelation(sync: WorkspaceSync, relation: Relation) {
  reportFailure(sync.relations.delete(relation.id));
}

/** Ids of issues blocked by at least one issue that is still open. */
export function blockedIssueIds(relations: Relation[], issues: Issue[]): Set<string> {
  const open = new Set(
    issues.filter((i) => i.status !== "done" && i.status !== "canceled").map((i) => i.id),
  );
  return new Set(
    relations.filter((r) => r.type === "blocks" && open.has(r.fromId)).map((r) => r.toId),
  );
}
