import { useLiveQuery } from "@tanstack/react-db";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, GitBranch, OctagonAlert, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  STATUS_LABEL,
  type Issue,
  type Label,
  type Member,
  type Project,
  type Status,
} from "../../shared/model";
import { useHotkey } from "../lib/hotkeys";
import { updateIssue } from "../lib/issue-actions";
import { useBlockedIssueIds } from "../sync/queries";
import { type WorkspaceSync } from "../sync/workspace-sync";
import { useWorkspace } from "../sync/use-workspace";
import { PriorityIcon as PriorityIconInline, StatusIcon } from "./icons";
import {
  AssigneeMenu,
  DueBadge,
  LabelChips,
  PriorityMenu,
  ProjectBadge,
  StatusMenu,
  byPriority,
} from "./issue-fields";
import { Avatar, cx, timeAgo } from "./ui";

/** Linear's group order: what's moving first, finished last. */
export const GROUP_ORDER: Status[] = ["in_progress", "todo", "backlog", "done", "canceled"];

/** Labels by id, and the ids of issues blocked by an open issue (blockers may be filtered out). */
function useIssueDecorations(sync: WorkspaceSync) {
  const { data: labels = [] } = useLiveQuery(() => sync.labels);
  const labelById = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);
  const blocked = useBlockedIssueIds(sync);
  const labelsOf = (issue: Issue): Label[] =>
    issue.labelIds.flatMap((id) => labelById.get(id) ?? []);
  return { labelsOf, blocked };
}

export function BlockedIcon() {
  return (
    <span title="Blocked by an open issue" className="inline-flex text-red-400">
      <OctagonAlert className="size-3.5" />
    </span>
  );
}

type ViewProps = {
  issues: Issue[];
  projects: Map<string, Project>;
  members: Member[];
  showProject: boolean;
  defaultProjectId?: string;
};

export function IssueList({ issues, projects, members, showProject, defaultProjectId }: ViewProps) {
  const { sync, workspace, me, openCreate } = useWorkspace();
  const { labelsOf, blocked } = useIssueDecorations(sync);
  const navigate = useNavigate();
  const canWrite = workspace.role !== "readonly";
  const [collapsed, setCollapsed] = useState<Set<Status>>(() => new Set(["canceled"]));
  const [selected, setSelected] = useState<string | null>(null);
  const childCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of issues) if (i.parentId) m.set(i.parentId, (m.get(i.parentId) ?? 0) + 1);
    return m;
  }, [issues]);

  const groups = GROUP_ORDER.map((status) => ({
    status,
    items: issues.filter((i) => i.status === status).toSorted(byPriority),
  })).filter((g) => g.items.length > 0);
  const flat = groups.flatMap((g) => (collapsed.has(g.status) ? [] : g.items));

  const move = (delta: number) => {
    const idx = flat.findIndex((i) => i.id === selected);
    const next = flat[Math.max(0, Math.min(flat.length - 1, idx === -1 ? 0 : idx + delta))];
    if (next) setSelected(next.id);
  };
  useHotkey("j", () => move(1));
  useHotkey("arrowdown", () => move(1));
  useHotkey("k", () => move(-1));
  useHotkey("arrowup", () => move(-1));
  useHotkey("enter", () => {
    const issue = flat.find((i) => i.id === selected);
    if (issue)
      void navigate({ to: "/$ws/issue/$key", params: { ws: workspace.slug, key: issue.key } });
  });
  const selectedIssue = flat.find((i) => i.id === selected);
  const setStatus = (status: Status) => {
    if (selectedIssue && canWrite) updateIssue(sync, selectedIssue.id, { status });
  };
  // 1–5 set the hovered/selected issue's status, in menu order.
  useHotkey("1", () => setStatus("backlog"));
  useHotkey("2", () => setStatus("todo"));
  useHotkey("3", () => setStatus("in_progress"));
  useHotkey("4", () => setStatus("done"));
  useHotkey("5", () => setStatus("canceled"));

  const rowRefs = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    if (selected) rowRefs.current.get(selected)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  if (groups.length === 0) return null;

  return (
    <div className="pb-24">
      {groups.map((g) => {
        const isCollapsed = collapsed.has(g.status);
        return (
          <section key={g.status}>
            <div className="sticky top-0 z-10 bg-canvas/95 px-2 pt-1.5 pb-0.5 backdrop-blur">
              <div className="flex h-8 items-center gap-2 rounded-md bg-raised px-2.5">
                <button
                  type="button"
                  className="flex items-center gap-2 text-[13px] font-medium"
                  onClick={() =>
                    setCollapsed((s) => {
                      const n = new Set(s);
                      if (n.has(g.status)) n.delete(g.status);
                      else n.add(g.status);
                      return n;
                    })
                  }
                >
                  <ChevronRight
                    className={cx(
                      "size-3.5 text-faint transition-transform",
                      !isCollapsed && "rotate-90",
                    )}
                  />
                  <StatusIcon status={g.status} />
                  {STATUS_LABEL[g.status]}
                  <span className="font-normal text-faint">{g.items.length}</span>
                </button>
                {canWrite && (
                  <button
                    type="button"
                    title={`New ${STATUS_LABEL[g.status]} issue`}
                    className="ml-auto rounded p-1 text-faint hover:bg-hover hover:text-fg"
                    onClick={() => openCreate({ status: g.status, projectId: defaultProjectId })}
                  >
                    <Plus className="size-3.5" />
                  </button>
                )}
              </div>
            </div>
            {!isCollapsed &&
              g.items.map((issue) => {
                const project = projects.get(issue.projectId);
                const pending = issue.number === 0;
                return (
                  <div
                    key={issue.id}
                    ref={(el) => {
                      if (el) rowRefs.current.set(issue.id, el);
                      else rowRefs.current.delete(issue.id);
                    }}
                    onMouseEnter={() => setSelected(issue.id)}
                    className={cx(
                      "group relative mx-2 flex h-10 items-center gap-2 rounded-md pr-2 pl-1 text-[13px] max-md:h-12 max-md:gap-1 max-md:pr-1 max-md:text-[14px]",
                      selected === issue.id ? "bg-hover" : "",
                      pending && "opacity-70",
                    )}
                  >
                    <div className="relative z-[1] flex items-center">
                      <PriorityMenu
                        value={issue.priority}
                        disabled={!canWrite}
                        onChange={(priority) => updateIssue(sync, issue.id, { priority })}
                      />
                    </div>
                    <span className="w-[4.5rem] shrink-0 truncate text-[12px] text-faint tabular-nums max-md:w-14">
                      {issue.key}
                    </span>
                    <div className="relative z-[1] flex items-center">
                      <StatusMenu
                        value={issue.status}
                        project={project}
                        disabled={!canWrite}
                        onChange={(status) => updateIssue(sync, issue.id, { status })}
                      />
                    </div>
                    <Link
                      to="/$ws/issue/$key"
                      params={{ ws: workspace.slug, key: issue.key }}
                      disabled={pending}
                      className="min-w-0 flex-1 truncate font-medium text-fg after:absolute after:inset-0 after:content-['']"
                    >
                      {issue.title}
                    </Link>
                    <div className="relative z-[1] flex min-w-0 items-center gap-2 max-md:shrink-0">
                      {blocked.has(issue.id) && <BlockedIcon />}
                      <LabelChips
                        labels={labelsOf(issue)}
                        className="max-w-72 flex-nowrap overflow-hidden max-md:hidden"
                      />
                      {childCount.get(issue.id) ? (
                        <span
                          className="inline-flex items-center gap-1 text-[11px] text-faint"
                          title="Sub-issues"
                        >
                          <GitBranch className="size-3" />
                          {childCount.get(issue.id)}
                        </span>
                      ) : null}
                      {issue.dueDate && <DueBadge date={issue.dueDate} />}
                      {/* The ID already starts with the project, and a phone needs the room. */}
                      {showProject && project && (
                        <span className="contents max-md:hidden">
                          <ProjectBadge project={project} />
                        </span>
                      )}
                      <span className="hidden w-8 text-right text-[11px] text-faint sm:inline">
                        {timeAgo(issue.updatedAt)}
                      </span>
                      <AssigneeMenu
                        value={issue.assigneeId}
                        members={members}
                        meId={me.id}
                        disabled={!canWrite}
                        onChange={(assigneeId) => updateIssue(sync, issue.id, { assigneeId })}
                      />
                    </div>
                  </div>
                );
              })}
          </section>
        );
      })}
    </div>
  );
}

export function IssueBoard({
  issues,
  projects,
  members,
  showProject,
  defaultProjectId,
}: ViewProps) {
  const { sync, workspace, openCreate } = useWorkspace();
  const { labelsOf, blocked } = useIssueDecorations(sync);
  const canWrite = workspace.role !== "readonly";
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<Status | null>(null);
  const memberById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const columns: Status[] = ["backlog", "todo", "in_progress", "done", "canceled"];

  return (
    <div className="flex h-full gap-3 overflow-x-auto p-4 max-md:snap-x max-md:snap-mandatory max-md:scroll-px-4 max-md:p-4 max-md:py-2">
      {columns.map((status) => {
        const items = issues.filter((i) => i.status === status).toSorted(byPriority);
        return (
          <div
            key={status}
            onDragOver={(e) => {
              if (!dragging) return;
              e.preventDefault();
              setOver(status);
            }}
            onDragLeave={() => setOver((o) => (o === status ? null : o))}
            onDrop={(e) => {
              e.preventDefault();
              const issue = issues.find((i) => i.id === dragging);
              if (issue && issue.status !== status) {
                const project = projects.get(issue.projectId);
                if (status === "backlog" && project?.backlogEnabled === false) return;
                updateIssue(sync, issue.id, { status });
              }
              setDragging(null);
              setOver(null);
            }}
            className={cx(
              "flex w-72 shrink-0 flex-col rounded-lg transition-colors max-md:w-[min(85vw,22rem)] max-md:snap-start",
              over === status ? "bg-selected/60" : "bg-transparent",
            )}
          >
            <div className="flex h-9 items-center gap-2 px-2 text-[13px] font-medium">
              <StatusIcon status={status} />
              {STATUS_LABEL[status]}
              <span className="font-normal text-faint">{items.length}</span>
              {canWrite && (
                <button
                  type="button"
                  className="ml-auto rounded p-1 text-faint hover:bg-hover hover:text-fg"
                  onClick={() => openCreate({ status, projectId: defaultProjectId })}
                >
                  <Plus className="size-3.5" />
                </button>
              )}
            </div>
            <div className="flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto px-1 pb-4">
              {items.map((issue) => {
                const assignee = issue.assigneeId ? memberById.get(issue.assigneeId) : undefined;
                const project = projects.get(issue.projectId);
                // Not draggable themselves, so dragging one drags the card.
                const toIssue = {
                  to: "/$ws/issue/$key",
                  params: { ws: workspace.slug, key: issue.key },
                  draggable: false,
                } as const;
                return (
                  <div
                    key={issue.id}
                    draggable={canWrite && issue.number !== 0}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      setDragging(issue.id);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                    className={cx(
                      "relative flex flex-col gap-2 rounded-lg border border-line bg-raised p-3 shadow-sm transition hover:border-faint/60",
                      dragging === issue.id && "opacity-40",
                    )}
                  >
                    <div className="flex items-center gap-2 text-[12px] text-faint">
                      {/* Touch can't drag a card to another column. */}
                      <span className="relative z-[1] -my-2 -ml-2 hidden pointer-coarse:inline-flex">
                        <StatusMenu
                          value={issue.status}
                          project={project}
                          disabled={!canWrite}
                          onChange={(next) => updateIssue(sync, issue.id, { status: next })}
                        />
                      </span>
                      <span className="tabular-nums">{issue.key}</span>
                      {/* Above the link that covers the card, for their tooltips; still links. */}
                      {blocked.has(issue.id) && (
                        <Link {...toIssue} tabIndex={-1} className="relative z-[1] inline-flex">
                          <BlockedIcon />
                        </Link>
                      )}
                      <Link {...toIssue} tabIndex={-1} className="relative z-[1] ml-auto">
                        <Avatar name={assignee?.name} size={18} />
                      </Link>
                    </div>
                    {/* Covers the card. */}
                    <Link
                      {...toIssue}
                      className="text-[13px] leading-snug font-medium text-fg after:absolute after:inset-0 after:content-[''] max-md:text-[14px]"
                    >
                      {issue.title}
                    </Link>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <PriorityBadge issue={issue} />
                      {issue.dueDate && <DueBadge date={issue.dueDate} />}
                      {showProject && project && <ProjectBadge project={project} />}
                      <LabelChips labels={labelsOf(issue)} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function PriorityBadge({ issue }: { issue: Issue }) {
  if (issue.priority === 0) return null;
  return (
    <span className="inline-flex h-5 items-center rounded border border-line px-1">
      <PriorityIconInline priority={issue.priority} />
    </span>
  );
}
