import { eq, inArray, isNull, not } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Columns3, Ellipsis, LayoutList, ListFilter, Plus, Search, Trash2, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  PRIORITIES,
  PRIORITY_LABEL,
  STATUSES,
  STATUS_LABEL,
  type Label,
  type Project,
} from "../../shared/model";
import { ConfirmDialog } from "../components/confirm";
import { PriorityIcon, StatusIcon } from "../components/icons";
import { IssueBoard, IssueList } from "../components/issue-views";
import { LabelDot, ProjectBadge } from "../components/issue-fields";
import { Menu } from "../components/menu";
import { toast } from "../components/toast";
import { Avatar, Button, Kbd, Spinner, chord, cx } from "../components/ui";
import { useWorkspace } from "../sync/use-workspace";

const searchSchema = z.object({
  view: z.enum(["list", "board"]).optional(),
  status: z.enum(STATUSES).optional(),
  priority: z.coerce.number().int().min(0).max(4).optional(),
  assignee: z.string().optional(),
  project: z.string().optional(),
  label: z.string().optional(),
  q: z.string().optional(),
  done: z.boolean().optional(),
});
type Search = z.infer<typeof searchSchema>;

export const Route = createFileRoute("/$ws/")({
  validateSearch: searchSchema,
  component: IssuesPage,
});

function IssuesPage() {
  const { sync, me, workspace, openCreate } = useWorkspace();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const set = (patch: Partial<Search>) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });

  const { data: projects = [] } = useLiveQuery(() => sync.projects);
  const { data: members = [] } = useLiveQuery(() => sync.members);
  const { data: labels = [] } = useLiveQuery(() => sync.labels);

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const project = projects.find((p) => p.key === search.project);
  const label = search.label
    ? labels.find((l) => l.name.toLowerCase() === search.label!.toLowerCase())
    : undefined;
  const assigneeId = search.assignee === "me" ? me.id : search.assignee;
  const view = search.view ?? "list";
  const q = search.q?.toLowerCase().trim();
  // "My issues" hides finished work unless asked, like Linear's default.
  const hideClosed = search.assignee === "me" && !search.done && view !== "board";

  // The structured filters run as a live query, maintained incrementally as issues change.
  // Text and label matching (per keystroke / array membership) run on that smaller result.
  const { data: filtered, isReady } = useLiveQuery({
    query: (qb) => {
      // Chained where() calls are ANDed.
      let query = qb.from({ i: sync.issues });
      if (project) query = query.where(({ i }) => eq(i.projectId, project.id));
      const status = search.status;
      if (status) query = query.where(({ i }) => eq(i.status, status));
      const priority = search.priority;
      if (priority !== undefined) query = query.where(({ i }) => eq(i.priority, priority));
      if (assigneeId === "none") query = query.where(({ i }) => isNull(i.assigneeId));
      else if (assigneeId) query = query.where(({ i }) => eq(i.assigneeId, assigneeId));
      if (hideClosed) query = query.where(({ i }) => not(inArray(i.status, ["done", "canceled"])));
      return query;
    },
  });
  const visible = filtered.filter(
    (i) =>
      // An unknown label name matches nothing rather than everything.
      (!search.label || (!!label && i.labelIds.includes(label.id))) &&
      (!q || i.title.toLowerCase().includes(q) || i.key.toLowerCase().startsWith(q)),
  );

  const title =
    search.assignee === "me" && !project
      ? "My issues"
      : project
        ? project.name
        : view === "board"
          ? "Board"
          : "All issues";
  const assignee = members.find((m) => m.id === assigneeId);
  const activeFilters = [
    search.status && {
      key: "status",
      label: (
        <>
          <StatusIcon status={search.status} size={12} /> {STATUS_LABEL[search.status]}
        </>
      ),
      clear: () => set({ status: undefined }),
    },
    search.priority !== undefined && {
      key: "priority",
      label: (
        <>
          <PriorityIcon priority={search.priority as 0} size={12} />{" "}
          {PRIORITY_LABEL[search.priority as 0]}
        </>
      ),
      clear: () => set({ priority: undefined }),
    },
    search.label && {
      key: "label",
      label: (
        <>
          {label && <LabelDot color={label.color} />} {label?.name ?? search.label}
        </>
      ),
      clear: () => set({ label: undefined }),
    },
    search.assignee &&
      search.assignee !== "me" && {
        key: "assignee",
        label: search.assignee === "none" ? "Unassigned" : (assignee?.name ?? "Someone"),
        clear: () => set({ assignee: undefined }),
      },
  ].filter(Boolean) as { key: string; label: ReactNode; clear: () => void }[];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
        {project && <ProjectBadge project={project} />}
        <h1 className="text-[14px] font-semibold">{title}</h1>
        <span className="text-[12px] text-faint">{isReady ? visible.length : ""}</span>
        {project && workspace.role === "admin" && (
          <ProjectActions
            project={project}
            onDeleted={() => set({ project: undefined })}
            deleteProject={(id) => sync.deleteProject(id)}
          />
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint" />
            <FilterInput
              value={search.q ?? ""}
              onChange={(value) => set({ q: value || undefined })}
            />
          </div>
          <FilterMenu search={search} set={set} members={members} labels={labels} meId={me.id} />
          <div className="flex h-7 items-center rounded-md border border-line p-0.5">
            <ViewToggle
              active={view === "list"}
              onClick={() => set({ view: undefined })}
              title="List"
            >
              <LayoutList className="size-3.5" />
            </ViewToggle>
            <ViewToggle
              active={view === "board"}
              onClick={() => set({ view: "board" })}
              title="Board"
            >
              <Columns3 className="size-3.5" />
            </ViewToggle>
          </div>
          {workspace.role !== "readonly" && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => openCreate({ projectId: project?.id })}
            >
              <Plus className="size-3.5" /> New issue
            </Button>
          )}
        </div>
      </header>

      {activeFilters.length > 0 && (
        <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-line px-4">
          {activeFilters.map((f) => (
            <span
              key={f.key}
              className="inline-flex h-6 items-center gap-1.5 rounded-md border border-line bg-raised pr-1 pl-2 text-[12px]"
            >
              {f.label}
              <button
                type="button"
                onClick={f.clear}
                className="rounded p-0.5 text-faint hover:bg-hover hover:text-fg"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          <button
            type="button"
            className="ml-1 text-[12px] text-faint hover:text-fg"
            onClick={() =>
              set({
                status: undefined,
                priority: undefined,
                label: undefined,
                assignee: search.assignee === "me" ? "me" : undefined,
              })
            }
          >
            Clear
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        {!isReady ? (
          <div className="flex h-40 items-center justify-center">
            <Spinner />
          </div>
        ) : projects.length === 0 ? (
          <EmptyState
            title="Welcome to your workspace"
            body={
              workspace.role === "admin"
                ? "Create a project to start tracking issues. Projects give issues their IDs, like QUO-1."
                : "No projects yet. Ask an admin to create one."
            }
          />
        ) : visible.length === 0 ? (
          <EmptyState
            title={search.assignee === "me" ? "Nothing on your plate" : "No issues"}
            body={
              activeFilters.length || q
                ? "No issues match these filters."
                : `Create an issue with C, or open search with ${chord("K")}.`
            }
          />
        ) : view === "board" ? (
          <IssueBoard
            issues={visible}
            projects={projectById}
            members={members}
            showProject={!project}
            defaultProjectId={project?.id}
          />
        ) : (
          <IssueList
            issues={visible}
            projects={projectById}
            members={members}
            showProject={!project}
            defaultProjectId={project?.id}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Typing updates local state immediately; the URL (the source of truth for sharing) follows.
 * Driving the input straight from the URL drops keystrokes, because navigation is async.
 */
function FilterInput({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  // Adopt URL changes (back/forward, cleared filters) only while the user isn't typing here;
  // otherwise a late URL update from an earlier keystroke would overwrite newer text.
  useEffect(() => {
    if (document.activeElement !== ref.current) setDraft(value);
  }, [value]);
  return (
    <input
      ref={ref}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        onChange(e.target.value);
      }}
      placeholder="Filter by title or ID"
      className="h-7 w-48 rounded-md border border-line bg-transparent pr-2 pl-7 text-[12px] outline-none placeholder:text-faint focus:border-accent/70"
    />
  );
}

function ViewToggle(props: {
  active: boolean;
  onClick: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={props.title}
      onClick={props.onClick}
      className={cx(
        "flex h-full items-center rounded px-1.5",
        props.active ? "bg-hover text-fg" : "text-faint hover:text-fg",
      )}
    >
      {props.children}
    </button>
  );
}

function FilterMenu(props: {
  search: Search;
  set: (p: Partial<Search>) => void;
  members: { id: string; name: string }[];
  labels: Label[];
  meId: string;
}) {
  type V = `status:${string}` | `priority:${number}` | `assignee:${string}` | `label:${string}`;
  return (
    <Menu<V>
      placeholder="Filter…"
      align="end"
      onSelect={(v) => {
        const [kind, value] = v.split(":") as [string, string];
        if (kind === "status") props.set({ status: value as Search["status"] });
        if (kind === "priority") props.set({ priority: Number(value) });
        if (kind === "assignee") props.set({ assignee: value });
        if (kind === "label") props.set({ label: v.slice("label:".length) });
      }}
      items={[
        ...STATUSES.map((s) => ({
          value: `status:${s}` as V,
          label: `Status: ${STATUS_LABEL[s]}`,
          icon: <StatusIcon status={s} />,
        })),
        ...PRIORITIES.map((p) => ({
          value: `priority:${p}` as V,
          label: `Priority: ${PRIORITY_LABEL[p]}`,
          icon: <PriorityIcon priority={p} />,
        })),
        ...props.labels.map((l) => ({
          value: `label:${l.name}` as V,
          label: `Label: ${l.name}`,
          icon: <LabelDot color={l.color} />,
        })),
        {
          value: "assignee:none",
          label: "Assignee: Unassigned",
          icon: <Avatar name={null} />,
        },
        ...props.members.map((m) => ({
          value: `assignee:${m.id}` as V,
          label: `Assignee: ${m.name}${m.id === props.meId ? " (you)" : ""}`,
          icon: <Avatar name={m.name} />,
        })),
      ]}
      trigger={(open) => (
        <Button size="sm" variant="ghost" onClick={open} className="border border-line">
          <ListFilter className="size-3.5" /> Filter
        </Button>
      )}
    />
  );
}

/** The "⋯" menu in a project's header. Admin only. */
function ProjectActions(props: {
  project: Project;
  deleteProject: (id: string) => Promise<unknown>;
  onDeleted: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Menu<"delete">
        placeholder="Project actions…"
        onSelect={() => setConfirming(true)}
        items={[
          { value: "delete", label: "Delete project…", icon: <Trash2 className="size-3.5" /> },
        ]}
        trigger={(open) => (
          <button
            type="button"
            title="Project actions"
            onClick={open}
            className="rounded p-1 text-faint hover:bg-hover hover:text-fg"
          >
            <Ellipsis className="size-4" />
          </button>
        )}
      />
      {confirming && (
        <ConfirmDialog
          title={`Delete project ${props.project.name}?`}
          body="This permanently deletes the project and every issue in it, with their comments. It cannot be undone."
          confirmLabel="Delete project"
          typeToConfirm={props.project.key}
          onConfirm={async () => {
            try {
              await props.deleteProject(props.project.id);
              toast(`Deleted project ${props.project.key}`);
              props.onDeleted();
            } catch (e) {
              toast((e as Error).message, "error");
            }
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex h-full min-h-64 flex-col items-center justify-center gap-2 text-center">
      <div className="text-[14px] font-medium">{title}</div>
      <p className="max-w-sm text-[13px] text-muted">{body}</p>
      <div className="mt-2 flex gap-3 text-[12px] text-faint">
        <span className="flex items-center gap-1">
          <Kbd>C</Kbd> create
        </span>
        <span className="flex items-center gap-1">
          <Kbd>{chord("K")}</Kbd> search
        </span>
        <span className="flex items-center gap-1">
          <Kbd>J</Kbd>
          <Kbd>K</Kbd> move
        </span>
      </div>
    </div>
  );
}
