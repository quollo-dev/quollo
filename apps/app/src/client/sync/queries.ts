import { and, eq, inArray, not, or } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import { useMemo } from "react";
import type { Issue } from "../../shared/model";
import type { WorkspaceSync } from "./workspace-sync";

/**
 * Shared live queries. TanStack DB maintains them incrementally: a change to one row updates
 * the result without re-running the query over the whole collection, and the component only
 * re-renders when its result changes.
 */

const CLOSED = ["done", "canceled"];

/** Ids of issues blocked by an issue that is still open. */
export function useBlockedIssueIds(sync: WorkspaceSync): Set<string> {
  const { data = [] } = useLiveQuery({
    query: (q) =>
      q
        .from({ r: sync.relations })
        .join({ b: sync.issues }, ({ r, b }) => eq(r.fromId, b.id), "inner")
        .where(({ r, b }) => and(eq(r.type, "blocks"), not(inArray(b.status, CLOSED))))
        .select(({ r }) => ({ id: r.id, toId: r.toId })),
  });
  return useMemo(() => new Set(data.map((d) => d.toId)), [data]);
}

/** One issue by id, or undefined (also while `id` is null). */
export function useIssueById(sync: WorkspaceSync, id: string | null | undefined) {
  return useLiveQuery({
    query: (q) =>
      id
        ? q
            .from({ i: sync.issues })
            .where(({ i }) => eq(i.id, id))
            .findOne()
        : undefined,
  }).data as Issue | undefined;
}

/** Issues by id, for a small set of ids (e.g. the other ends of an issue's relations). */
export function useIssuesByIds(sync: WorkspaceSync, ids: string[]): Map<string, Issue> {
  const { data = [] } = useLiveQuery({
    query: (q) =>
      ids.length > 0 ? q.from({ i: sync.issues }).where(({ i }) => inArray(i.id, ids)) : undefined,
  });
  return useMemo(() => new Map(data.map((i) => [i.id, i])), [data]);
}

/** Relations that start or end at `issueId`. */
export function useRelationsOf(sync: WorkspaceSync, issueId: string | undefined) {
  const { data = [] } = useLiveQuery({
    query: (q) =>
      issueId
        ? q
            .from({ r: sync.relations })
            .where(({ r }) => or(eq(r.fromId, issueId), eq(r.toId, issueId)))
        : undefined,
  });
  return data;
}

/** Sub-issues of `parentId`. */
export function useChildren(sync: WorkspaceSync, parentId: string | undefined) {
  const { data = [] } = useLiveQuery({
    query: (q) =>
      parentId ? q.from({ i: sync.issues }).where(({ i }) => eq(i.parentId, parentId)) : undefined,
  });
  return data;
}
