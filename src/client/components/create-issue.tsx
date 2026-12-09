import { useLiveQuery } from "@tanstack/react-db";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MAX_DESCRIPTION, MAX_TITLE, type Priority, type Status } from "../../shared/model";
import { createIssue } from "../lib/issue-actions";
import { useIssueById } from "../sync/queries";
import { useWorkspace } from "../sync/use-workspace";
import {
  AssigneeMenu,
  DueDateChip,
  PriorityMenu,
  ProjectMenu,
  StatusMenu,
  statusesFor,
} from "./issue-fields";
import { Button, Kbd, MOD, Spinner, cx } from "./ui";

export type CreateDefaults = {
  projectId?: string;
  status?: Status;
  assigneeId?: string | null;
  parentId?: string | null;
};

export function CreateIssueDialog({
  defaults,
  onClose,
}: {
  defaults: CreateDefaults;
  onClose: () => void;
}) {
  const { sync, me, workspace, openNewProject } = useWorkspace();
  const { data: projects = [], isReady } = useLiveQuery(() => sync.projects);
  const { data: members = [] } = useLiveQuery(() => sync.members);

  const [projectId, setProjectId] = useState(defaults.projectId ?? projects[0]?.id ?? "");
  const project = projects.find((p) => p.id === projectId) ?? projects[0];
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<Status | undefined>(defaults.status);
  const [priority, setPriority] = useState<Priority>(0);
  const [assigneeId, setAssigneeId] = useState<string | null>(defaults.assigneeId ?? null);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [createMore, setCreateMore] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const parent = useIssueById(sync, defaults.parentId);

  const effectiveStatus =
    status && project && statusesFor(project).includes(status) ? status : statusesFor(project)[0]!;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!project && !isReady) {
    return (
      <Overlay onClose={onClose}>
        <div className="flex h-24 items-center justify-center">
          <Spinner />
        </div>
      </Overlay>
    );
  }

  if (!project) {
    return (
      <Overlay onClose={onClose}>
        <div className="flex flex-col items-start gap-3 p-6 text-[13px] text-muted">
          <p>
            Issues live in a project, which gives them IDs like QUO-1.{" "}
            {workspace.role === "admin" ? "Create one first." : "Ask an admin to create one."}
          </p>
          {workspace.role === "admin" && (
            <Button
              variant="primary"
              onClick={() => {
                onClose();
                openNewProject();
              }}
            >
              Create project
            </Button>
          )}
        </div>
      </Overlay>
    );
  }

  const submit = () => {
    if (!title.trim()) return;
    createIssue(sync, me.id, {
      project,
      title,
      description,
      status: effectiveStatus,
      priority,
      assigneeId,
      dueDate,
      parentId: defaults.parentId ?? null,
    });
    if (createMore) {
      setTitle("");
      setDescription("");
      titleRef.current?.focus();
    } else onClose();
  };

  return (
    <Overlay onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
      >
        <div className="flex items-center gap-2 px-5 pt-4 text-xs text-muted">
          <span className="rounded bg-hover px-1.5 py-0.5 font-medium text-fg">{project.key}</span>
          <span>›</span>
          <span>{parent ? `New sub-issue of ${parent.key}` : "New issue"}</span>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto rounded p-1 text-faint hover:bg-hover hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </div>
        <input
          ref={titleRef}
          autoFocus
          className="w-full bg-transparent px-5 pt-3 text-lg font-medium outline-none placeholder:text-faint"
          placeholder="Issue title"
          maxLength={MAX_TITLE}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <textarea
          className="min-h-28 w-full resize-none bg-transparent px-5 pt-2 text-[13.5px] leading-relaxed outline-none placeholder:text-faint"
          placeholder="Add description… (markdown)"
          maxLength={MAX_DESCRIPTION}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className="flex flex-wrap gap-1.5 px-5 pb-4">
          <StatusMenu
            trigger="chip"
            value={effectiveStatus}
            project={project}
            onChange={setStatus}
          />
          <PriorityMenu trigger="chip" value={priority} onChange={setPriority} />
          <AssigneeMenu
            trigger="chip"
            value={assigneeId}
            members={members}
            meId={me.id}
            onChange={setAssigneeId}
          />
          <ProjectMenu
            value={project.id}
            projects={projects}
            onChange={setProjectId}
            disabled={!!parent}
          />
          <DueDateChip value={dueDate} onChange={setDueDate} />
        </div>
        <div className="flex items-center gap-3 border-t border-line px-5 py-3">
          <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs text-muted select-none">
            <span
              className={cx(
                "relative h-4 w-7 rounded-full transition-colors",
                createMore ? "bg-accent" : "bg-line",
              )}
            >
              <span
                className={cx(
                  "absolute top-0.5 size-3 rounded-full bg-white transition-all",
                  createMore ? "left-3.5" : "left-0.5",
                )}
              />
            </span>
            <input
              type="checkbox"
              className="sr-only"
              checked={createMore}
              onChange={(e) => setCreateMore(e.target.checked)}
            />
            Create more
          </label>
          <Button type="submit" variant="primary" disabled={!title.trim()}>
            Create issue
            <span className="ml-1 flex gap-0.5 opacity-70">
              <Kbd>{MOD}</Kbd>
              <Kbd>↵</Kbd>
            </span>
          </Button>
        </div>
      </form>
    </Overlay>
  );
}

export function Overlay({
  children,
  onClose,
  wide,
}: {
  children: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center bg-black/50 px-4 pt-[12vh] backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={cx(
          "w-full overflow-hidden rounded-xl border border-line bg-raised shadow-2xl shadow-black/40 animate-in",
          wide ? "max-w-2xl" : "max-w-xl",
        )}
      >
        {children}
      </div>
    </div>
  );
}
