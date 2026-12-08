import { CalendarDays } from "lucide-react";
import type { ReactNode } from "react";
import {
  PRIORITIES,
  PRIORITY_LABEL,
  STATUSES,
  STATUS_LABEL,
  type Issue,
  type Member,
  type Priority,
  type Project,
  type Status,
} from "../../shared/model";
import { PriorityIcon, StatusIcon } from "./icons";
import { Menu } from "./menu";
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
        "inline-flex h-7 items-center gap-1.5 rounded-md border border-line px-2 text-xs text-fg transition-colors",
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
      className="inline-flex size-6 items-center justify-center rounded hover:bg-hover disabled:hover:bg-transparent"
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
  const sorted = [...props.members].sort((a, b) =>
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
        "relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-line px-2 text-xs hover:bg-hover",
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
