import { type Collection, and, gt, not, eq } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import { CalendarDays, Plus, Tag } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  MAX_LABELS_PER_ISSUE,
  PRIORITIES,
  PRIORITY_LABEL,
  STATUSES,
  STATUS_LABEL,
  type Issue,
  type Label,
  type Member,
  type Priority,
  type Project,
  type Status,
} from "../../shared/model";
import { PriorityIcon, StatusIcon } from "./icons";
import { Menu, MenuPanel } from "./menu";
import { toast } from "./toast";
import { Avatar, cx, formatDue } from "./ui";

export function statusesFor(project: Project | undefined): Status[] {
  return STATUSES.filter((s) => s !== "backlog" || project?.backlogEnabled !== false);
}

/** Compact pill used for properties in the detail panel and the create dialog. */
export function Chip(props: {
  onClick?: () => void;
  disabled?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={props.onClick}
      className={cx(
        "inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2 text-xs text-fg transition-colors max-md:h-8 max-md:px-2.5",
        "hover:bg-hover disabled:cursor-default disabled:hover:bg-transparent",
        props.className,
      )}
    >
      {props.children}
    </button>
  );
}

/** Icon-only trigger used inside dense rows. */
export function IconButton(props: {
  onClick: () => void;
  disabled?: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={props.title}
      disabled={props.disabled}
      onClick={props.onClick}
      className="inline-flex size-6 items-center justify-center rounded pointer-coarse:size-8 hover:bg-hover disabled:hover:bg-transparent"
    >
      {props.children}
    </button>
  );
}

export function StatusMenu(props: {
  value: Status;
  project?: Project;
  disabled?: boolean;
  onChange: (s: Status) => void;
  trigger?: "icon" | "chip";
}) {
  return (
    <Menu
      disabled={props.disabled}
      placeholder="Change status…"
      value={props.value}
      onSelect={props.onChange}
      items={statusesFor(props.project).map((s, i) => ({
        value: s,
        label: STATUS_LABEL[s],
        icon: <StatusIcon status={s} />,
        hint: String(i + 1),
      }))}
      trigger={(open) =>
        props.trigger === "chip" ? (
          <Chip onClick={open} disabled={props.disabled}>
            <StatusIcon status={props.value} />
            {STATUS_LABEL[props.value]}
          </Chip>
        ) : (
          <IconButton title={STATUS_LABEL[props.value]} onClick={open} disabled={props.disabled}>
            <StatusIcon status={props.value} />
          </IconButton>
        )
      }
    />
  );
}

export function PriorityMenu(props: {
  value: Priority;
  disabled?: boolean;
  onChange: (p: Priority) => void;
  trigger?: "icon" | "chip";
}) {
  const order: Priority[] = [0, 1, 2, 3, 4];
  return (
    <Menu
      disabled={props.disabled}
      placeholder="Set priority…"
      value={props.value}
      onSelect={props.onChange}
      items={order
        .filter((p) => PRIORITIES.includes(p))
        .map((p) => ({ value: p, label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} /> }))}
      trigger={(open) =>
        props.trigger === "chip" ? (
          <Chip onClick={open} disabled={props.disabled}>
            <PriorityIcon priority={props.value} />
            {PRIORITY_LABEL[props.value]}
          </Chip>
        ) : (
          <IconButton title={PRIORITY_LABEL[props.value]} onClick={open} disabled={props.disabled}>
            <PriorityIcon priority={props.value} />
          </IconButton>
        )
      }
    />
  );
}

export function AssigneeMenu(props: {
  value: string | null;
  members: Member[];
  meId: string;
  disabled?: boolean;
  onChange: (id: string | null) => void;
  trigger?: "icon" | "chip";
}) {
  const current = props.members.find((m) => m.id === props.value);
  // Someone who left stays listed only where they are still the assignee.
  const sorted = props.members
    .filter((m) => !m.removed || m.id === props.value)
    .toSorted((a, b) =>
      a.id === props.meId ? -1 : b.id === props.meId ? 1 : a.name.localeCompare(b.name),
    );
  return (
    <Menu<string | null>
      disabled={props.disabled}
      placeholder="Assign to…"
      value={props.value}
      onSelect={props.onChange}
      align="end"
      items={[
        { value: null, label: "No assignee", icon: <Avatar name={null} /> },
        ...sorted.map((m) => ({
          value: m.id,
          label: m.id === props.meId ? `${m.name} (you)` : m.name,
          icon: <Avatar name={m.name} />,
        })),
      ]}
      trigger={(open) =>
        props.trigger === "chip" ? (
          <Chip onClick={open} disabled={props.disabled}>
            <Avatar name={current?.name} size={16} />
            {current?.name ?? "Assignee"}
          </Chip>
        ) : (
          <IconButton
            title={current?.name ?? "Unassigned"}
            onClick={open}
            disabled={props.disabled}
          >
            <Avatar name={current?.name} size={18} />
          </IconButton>
        )
      }
    />
  );
}

export function ProjectMenu(props: {
  value: string;
  projects: Project[];
  disabled?: boolean;
  onChange: (id: string) => void;
}) {
  const current = props.projects.find((p) => p.id === props.value);
  return (
    <Menu
      disabled={props.disabled}
      placeholder="Move to project…"
      value={props.value}
      onSelect={props.onChange}
      items={props.projects.map((p) => ({
        value: p.id,
        label: p.name,
        icon: <ProjectBadge project={p} />,
      }))}
      trigger={(open) => (
        <Chip onClick={open} disabled={props.disabled}>
          {current && <ProjectBadge project={current} />}
          {current?.name ?? "Project"}
        </Chip>
      )}
    />
  );
}

export function ProjectBadge({ project }: { project: Pick<Project, "key"> }) {
  return (
    <span className="inline-flex h-4 min-w-6 items-center justify-center rounded bg-hover px-1 text-[9.5px] font-semibold tracking-wide text-muted">
      {project.key}
    </span>
  );
}

export function DueDateChip(props: {
  value: string | null;
  disabled?: boolean;
  onChange: (d: string | null) => void;
}) {
  const due = props.value ? formatDue(props.value) : null;
  return (
    <label
      className={cx(
        "relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-line px-2 text-xs max-md:h-8 max-md:px-2.5 hover:bg-hover",
        due?.overdue ? "text-red-400" : "text-fg",
        props.disabled && "pointer-events-none",
      )}
    >
      <CalendarDays className="size-3.5 text-muted" />
      {due ? due.label : "Due date"}
      <input
        type="date"
        disabled={props.disabled}
        className="absolute inset-0 cursor-pointer opacity-0 [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:h-full [&::-webkit-calendar-picker-indicator]:w-full"
        value={props.value ?? ""}
        onChange={(e) => props.onChange(e.target.value || null)}
      />
    </label>
  );
}

export function DueBadge({ date }: { date: string }) {
  const due = formatDue(date);
  return (
    <span
      className={cx(
        "inline-flex h-5 items-center gap-1 rounded border border-line px-1.5 text-[11px]",
        due.overdue ? "text-red-400" : "text-muted",
      )}
    >
      <CalendarDays className="size-3" />
      {due.label}
    </span>
  );
}

export const byUpdated = (a: Issue, b: Issue) => b.updatedAt - a.updatedAt;
/** Linear's default ordering inside a group: priority (urgent first, none last), then newest. */
export const byPriority = (a: Issue, b: Issue) =>
  (a.priority || 9) - (b.priority || 9) || b.updatedAt - a.updatedAt;

export function LabelDot({ color, size = 8 }: { color: string; size?: number }) {
  return (
    <span
      className="inline-block shrink-0 rounded-full"
      style={{ width: size, height: size, background: color }}
    />
  );
}

/** Coloured dot plus name, one pill per label. */
export function LabelChips({ labels, className }: { labels: Label[]; className?: string }) {
  if (labels.length === 0) return null;
  return (
    <span className={cx("inline-flex min-w-0 flex-wrap items-center gap-1", className)}>
      {labels.map((l) => (
        <span
          key={l.id}
          className="inline-flex h-5 max-w-32 items-center gap-1.5 rounded-full border border-line px-2 text-[11px] text-muted"
        >
          <LabelDot color={l.color} size={7} />
          <span className="truncate">{l.name}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * Multi-select label picker. Typing a new name offers to create it (any user can);
 * `onToggle` adds or removes one label, so concurrent picks never overwrite each other.
 */
export function LabelMenu(props: {
  value: string[];
  labels: Label[];
  disabled?: boolean;
  onToggle: (labelId: string) => void;
  onCreate: (name: string) => Promise<Label>;
  trigger?: "icon" | "chip";
}) {
  const selected = props.labels.filter((l) => props.value.includes(l.id));
  /** False, with a toast, when adding one more would pass the cap (removing always works). */
  const roomFor = (labelId: string | null) => {
    if (labelId && props.value.includes(labelId)) return true;
    if (props.value.length < MAX_LABELS_PER_ISSUE) return true;
    toast(`An issue can have at most ${MAX_LABELS_PER_ISSUE} labels`, "error");
    return false;
  };
  return (
    <Menu
      multi
      disabled={props.disabled}
      placeholder="Add labels…"
      values={props.value}
      onSelect={(id) => roomFor(id) && props.onToggle(id)}
      createLabel="Create label"
      onCreate={async (name) => {
        if (!roomFor(null)) return;
        try {
          const label = await props.onCreate(name);
          if (!props.value.includes(label.id)) props.onToggle(label.id);
        } catch (e) {
          toast((e as Error).message, "error");
        }
      }}
      items={props.labels.map((l) => ({
        value: l.id,
        label: l.name,
        icon: <LabelDot color={l.color} />,
      }))}
      trigger={(open) =>
        props.trigger === "chip" ? (
          selected.length > 0 ? (
            <button
              type="button"
              disabled={props.disabled}
              onClick={open}
              className="-mx-1 rounded-md p-1 text-left hover:bg-hover disabled:hover:bg-transparent"
            >
              <LabelChips labels={selected} />
            </button>
          ) : (
            <Chip onClick={open} disabled={props.disabled}>
              <Tag className="size-3.5 text-muted" />
              Add label
            </Chip>
          )
        ) : (
          <IconButton title="Labels" onClick={open} disabled={props.disabled}>
            <Tag className="size-3.5 text-faint" />
          </IconButton>
        )
      }
    />
  );
}

/** How the current issue relates to another, phrased from its side. */
export type RelationKind = "blocked_by" | "blocks" | "related" | "duplicate_of";
export const RELATION_KIND_LABEL: Record<RelationKind, string> = {
  blocked_by: "Blocked by",
  blocks: "Blocks",
  related: "Related to",
  duplicate_of: "Duplicate of",
};

/** Two steps: pick the kind of relation, then the other issue. */
export function RelationMenu(props: {
  issue: Issue;
  /** The workspace's issues; only read while the issue step is open. */
  collection: Collection<Issue, string>;
  disabled?: boolean;
  onAdd: (kind: RelationKind, otherId: string) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [step, setStep] = useState<
    { rect: DOMRect; kind: null } | { rect: DOMRect; kind: RelationKind } | null
  >(null);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        disabled={props.disabled}
        onClick={() => {
          if (anchor.current) setStep({ rect: anchor.current.getBoundingClientRect(), kind: null });
        }}
        className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-faint hover:bg-hover hover:text-fg"
      >
        <Plus className="size-3.5" /> Add
      </button>
      {step &&
        createPortal(
          step.kind === null ? (
            <MenuPanel<RelationKind>
              key="kind"
              rect={step.rect}
              align="end"
              placeholder="Relation type…"
              items={(Object.keys(RELATION_KIND_LABEL) as RelationKind[]).map((k) => ({
                value: k,
                label: RELATION_KIND_LABEL[k],
              }))}
              // Picking closes this panel first; open the issue step on the next tick.
              onSelect={(kind) => {
                const rect = step.rect;
                setTimeout(() => setStep({ rect, kind }));
              }}
              onClose={() => setStep((s) => (s?.kind === null ? null : s))}
            />
          ) : (
            <IssuePicker
              key="issue"
              rect={step.rect}
              placeholder={`${RELATION_KIND_LABEL[step.kind]}…`}
              collection={props.collection}
              excludeId={props.issue.id}
              onSelect={(id) => props.onAdd(step.kind, id)}
              onClose={() => setStep(null)}
            />
          ),
          document.body,
        )}
    </>
  );
}

/** The issue step of RelationMenu: subscribes to the issue list only while it is open. */
function IssuePicker(props: {
  rect: DOMRect;
  placeholder: string;
  collection: Collection<Issue, string>;
  excludeId: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const { data: candidates } = useLiveQuery({
    query: (q) =>
      q
        .from({ i: props.collection })
        // number 0: an optimistic issue the server hasn't numbered yet.
        .where(({ i }) => and(not(eq(i.id, props.excludeId)), gt(i.number, 0)))
        .orderBy(({ i }) => i.updatedAt, "desc"),
  });
  return (
    <MenuPanel<string>
      rect={props.rect}
      align="end"
      placeholder={props.placeholder}
      items={candidates.map((i) => ({
        value: i.id,
        label: `${i.key} ${i.title}`,
        icon: <StatusIcon status={i.status} />,
      }))}
      onSelect={props.onSelect}
      onClose={props.onClose}
    />
  );
}
