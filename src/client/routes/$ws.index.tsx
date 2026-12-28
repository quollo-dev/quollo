import { eq, inArray, isNull, not, or } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  CircleDashed,
  CircleUser,
  Columns3,
  Ellipsis,
  LayoutList,
  ListFilter,
  Plus,
  Search,
  SignalHigh,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  PRIORITIES,
  PRIORITY_LABEL,
  STATUSES,
  STATUS_LABEL,
  type Project,
  type Status,
} from "../../shared/model";
import { DeleteProjectDialog } from "../components/delete-project";
import { PriorityIcon, StatusIcon } from "../components/icons";
import { IssueBoard, IssueList } from "../components/issue-views";
import { LabelDot, ProjectBadge } from "../components/issue-fields";
import { FilterFieldMenu, FilterMenu, type FilterField } from "../components/filter-menu";
import { Menu } from "../components/menu";
import { Avatar, Button, Kbd, Spinner, chord, cx } from "../components/ui";
import { useWorkspace } from "../sync/use-workspace";

/** A filter that may hold several values; a lone value (older links, `{assignee: "me"}`) is one. */
const many = <T extends z.ZodType>(item: T) =>
  z.preprocess((v) => (v === undefined || Array.isArray(v) ? v : [v]), z.array(item).optional());

const searchSchema = z.object({
  view: z.enum(["list", "board"]).optional(),
  status: many(z.enum(STATUSES)),
  priority: many(z.coerce.number().int().min(0).max(4)),
  /** Member ids, plus "me" and "none" (unassigned). */
  assignee: many(z.string()),
  project: z.string().optional(),
  /** Label names, matched without case. */
  label: many(z.string()),
  q: z.string().optional(),
  done: z.boolean().optional(),
});
type Search = z.infer<typeof searchSchema>;

const toggle = <T,>(list: T[], value: T) =>
  list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
const orUndefined = <T,>(list: T[]) => (list.length ? list : undefined);

export const Route = createFileRoute("/$ws/")({
  validateSearch: searchSchema,
  component: IssuesPage,
});

function IssuesPage() {
  const { sync, me, workspace, openCreate, openNewProject } = useWorkspace();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const set = (patch: Partial<Search>) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });

  const { data: projects = [] } = useLiveQuery(() => sync.projects);
  const { data: members = [] } = useLiveQuery(() => sync.members);
  const { data: labels = [] } = useLiveQuery(() => sync.labels);

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const project = projects.find((p) => p.key === search.project);
  const statuses = search.status ?? [];
  const priorities = search.priority ?? [];
  const assignees = search.assignee ?? [];
  const labelNames = (search.label ?? []).map((n) => n.toLowerCase());
  // "My issues" is the assignee filter holding just "me"; it reads as a view, not a filter chip.
  const myIssues = assignees.length === 1 && assignees[0] === "me";
  const assigneeIds = assignees.filter((a) => a !== "none").map((a) => (a === "me" ? me.id : a));
  const unassigned = assignees.includes("none");
  // Unknown label names match nothing rather than everything.
  const labelIds = new Set(
    labels.filter((l) => labelNames.includes(l.name.toLowerCase())).map((l) => l.id),
  );
  const view = search.view ?? "list";
  const q = search.q?.toLowerCase().trim();
  // "My issues" hides finished work unless asked, like Linear's default.
  // An explicit status filter wins: picking "Done" there should show done issues.
  const hideClosed = myIssues && !search.done && view !== "board" && statuses.length === 0;

  // The structured filters run as a live query, maintained incrementally as issues change.
  // Text and label matching (per keystroke / array membership) run on that smaller result.
  const { data: filtered, isReady } = useLiveQuery({
    query: (qb) => {
      // Chained where() calls are ANDed.
      let query = qb.from({ i: sync.issues });
      if (project) query = query.where(({ i }) => eq(i.projectId, project.id));
      if (statuses.length) query = query.where(({ i }) => inArray(i.status, statuses));
      if (priorities.length) query = query.where(({ i }) => inArray(i.priority, priorities));
      if (unassigned && assigneeIds.length)
        query = query.where(({ i }) =>
          or(isNull(i.assigneeId), inArray(i.assigneeId, assigneeIds)),
        );
      else if (unassigned) query = query.where(({ i }) => isNull(i.assigneeId));
      else if (assigneeIds.length)
        query = query.where(({ i }) => inArray(i.assigneeId, assigneeIds));
      if (hideClosed) query = query.where(({ i }) => not(inArray(i.status, ["done", "canceled"])));
      return query;
    },
  });
  const visible = filtered.filter(
    (i) =>
      (labelNames.length === 0 || i.labelIds.some((id) => labelIds.has(id))) &&
      (!q || i.title.toLowerCase().includes(q) || i.key.toLowerCase().startsWith(q)),
  );

  const title =
    myIssues && !project
      ? "My issues"
      : project
        ? project.name
        : view === "board"
          ? "Board"
          : "All issues";
  const fields: FilterField[] = [
    {
      key: "status",
      label: "Status",
      icon: <CircleDashed className="size-3.5" />,
      values: STATUSES.map((s) => ({
        value: s,
        label: STATUS_LABEL[s],
        icon: <StatusIcon status={s} />,
      })),
      selected: statuses,
      toggle: (v) => void set({ status: orUndefined(toggle(statuses, v as Status)) }),
    },
    {
      key: "priority",
      label: "Priority",
      icon: <SignalHigh className="size-3.5" />,
      values: PRIORITIES.map((p) => ({
        value: String(p),
        label: PRIORITY_LABEL[p],
        icon: <PriorityIcon priority={p} />,
      })),
      selected: priorities.map(String),
      toggle: (v) => void set({ priority: orUndefined(toggle(priorities, Number(v))) }),
    },
    {
      key: "assignee",
      label: "Assignee",
      icon: <CircleUser className="size-3.5" />,
      values: [
        { value: "none", label: "Unassigned", icon: <Avatar name={null} /> },
        ...members.map((m) => ({
          value: m.id,
          label: m.id === me.id ? `${m.name} (you)` : m.name,
          icon: <Avatar name={m.name} />,
        })),
      ],
      // "me" is the signed-in member: show it ticked as them.
      selected: myIssues ? [] : assignees.map((a) => (a === "me" ? me.id : a)),
      toggle: (v) => {
        const current = myIssues ? [] : assignees.map((a) => (a === "me" ? me.id : a));
        void set({ assignee: orUndefined(toggle(current, v)) });
      },
    },
    {
      key: "label",
      label: "Label",
      icon: <Tag className="size-3.5" />,
      values: labels.map((l) => ({
        value: l.name.toLowerCase(),
        label: l.name,
        icon: <LabelDot color={l.color} />,
      })),
      selected: labelNames,
      toggle: (v) => void set({ label: orUndefined(toggle(labelNames, v)) }),
    },
  ];
  const activeFields = fields.filter((f) => f.selected.length > 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4 max-md:h-13 max-md:border-b-0">
        {project && <ProjectBadge project={project} />}
        <h1 className="text-[14px] font-semibold max-md:truncate max-md:text-[17px]">{title}</h1>
        <span className="text-[12px] text-faint">{isReady ? visible.length : ""}</span>
        {project && workspace.role === "admin" && (
          <ProjectActions project={project} onDeleted={() => set({ project: undefined })} />
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <FilterInput
            value={search.q ?? ""}
            onChange={(value) => set({ q: value || undefined })}
            className="w-48 max-md:hidden"
          />
          <FilterMenu
            fields={fields}
            align="end"
            trigger={(open) => (
              <Button
                size="sm"
                variant="ghost"
                onClick={open}
                className="border border-line max-md:w-9 max-md:px-0"
              >
                <ListFilter className="size-3.5" /> <span className="max-md:sr-only">Filter</span>
              </Button>
            )}
          />
          <div className="flex h-7 items-center rounded-md border border-line p-0.5 max-md:h-8">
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
              className="max-md:w-9 max-md:px-0"
            >
              <Plus className="size-3.5" /> <span className="max-md:sr-only">New issue</span>
            </Button>
          )}
        </div>
      </header>
      {/* The header has no room for it on a phone. */}
      <div className="shrink-0 border-b border-line px-4 pb-2.5 md:hidden">
        <FilterInput
          value={search.q ?? ""}
          onChange={(value) => set({ q: value || undefined })}
          className="w-full"
        />
      </div>

      {activeFields.length > 0 && (
        <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-line px-4 max-md:h-12 max-md:overflow-x-auto max-md:whitespace-nowrap max-md:[&>*]:shrink-0">
          {activeFields.map((f) => (
            <FilterChip key={f.key} field={f} clear={() => set({ [f.key]: undefined })} />
          ))}
          <button
            type="button"
            className="ml-1 text-[12px] text-faint hover:text-fg"
            onClick={() =>
              set({
                status: undefined,
                priority: undefined,
                label: undefined,
                assignee: myIssues ? ["me"] : undefined,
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
            action={
              workspace.role === "admin" && (
                <Button variant="primary" onClick={openNewProject}>
                  Create project
                </Button>
              )
            }
          />
        ) : visible.length === 0 ? (
          <EmptyState
            title={myIssues ? "Nothing on your plate" : "No issues"}
            body={
              activeFields.length || q ? (
                "No issues match these filters."
              ) : (
                <>
                  <span className="max-md:hidden">
                    Create an issue with C, or open search with {chord("K")}.
                  </span>
                  <span className="md:hidden">Create an issue with +.</span>
                </>
              )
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
function FilterInput({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (q: string) => void;
  className: string;
}) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  // Adopt URL changes (back/forward, cleared filters) only while the user isn't typing here;
  // otherwise a late URL update from an earlier keystroke would overwrite newer text.
  useEffect(() => {
    if (document.activeElement !== ref.current) setDraft(value);
  }, [value]);
  return (
    <div className={cx("relative", className)}>
      <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint" />
      <input
        ref={ref}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          onChange(e.target.value);
        }}
        placeholder="Filter by title or ID"
        className="h-7 w-full rounded-md border border-line bg-transparent pr-2 pl-7 text-[12px] outline-none placeholder:text-faint focus:border-accent/70 max-md:h-9"
      />
    </div>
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
        "flex h-full items-center rounded px-1.5 max-md:px-2.5",
        props.active ? "bg-hover text-fg" : "text-faint hover:text-fg",
      )}
    >
      {props.children}
    </button>
  );
}

/** "Status: Todo, In Progress": clicking reopens the field's values, × clears it. */
function FilterChip({ field, clear }: { field: FilterField; clear: () => void }) {
  // A selected value with no match (a renamed label, a removed member) still shows, by its raw value.
  const picked = field.selected.map(
    (sel) => field.values.find((v) => v.value === sel) ?? { value: sel, label: sel },
  );
  return (
    <span className="inline-flex h-6 items-center rounded-md border border-line bg-raised text-[12px]">
      <FilterFieldMenu
        field={field}
        trigger={(open) => (
          <button
            type="button"
            onClick={open}
            className="inline-flex h-6 items-center gap-1.5 rounded-l-md pr-1 pl-2 hover:bg-hover"
          >
            <span className="text-faint">{field.label}:</span>
            {picked.length === 1 && picked[0]!.icon}
            {picked.length <= 2
              ? picked.map((v) => v.label).join(", ")
              : `${picked.length} selected`}
          </button>
        )}
      />
      <button
        type="button"
        onClick={clear}
        aria-label={`Clear ${field.label} filter`}
        className="mr-0.5 rounded p-0.5 text-faint hover:bg-hover hover:text-fg"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

/** The "⋯" menu in a project's header. Admin only. */
function ProjectActions(props: { project: Project; onDeleted: () => void }) {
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
        <DeleteProjectDialog
          project={props.project}
          onDeleted={props.onDeleted}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}

function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-64 flex-col items-center justify-center gap-2 text-center max-md:px-6">
      <div className="text-[14px] font-medium">{title}</div>
      <p className="max-w-sm text-[13px] text-muted">{body}</p>
      {action && <div className="mt-2">{action}</div>}
      <div className="mt-2 flex gap-3 text-[12px] text-faint max-md:hidden">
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
