import { useLiveQuery } from "@tanstack/react-db";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Check, Copy, Plus } from "lucide-react";
import { useState } from "react";
import { STATUS_LABEL } from "../../shared/model";
import { StatusIcon } from "../components/icons";
import {
  AssigneeMenu,
  DueDateChip,
  PriorityMenu,
  ProjectBadge,
  StatusMenu,
  byPriority,
} from "../components/issue-fields";
import { Markdown } from "../components/markdown";
import { reportFailure } from "../components/toast";
import { Avatar, Button, Kbd, Spinner, Textarea, cx, timeAgo } from "../components/ui";
import { useHotkey } from "../lib/hotkeys";
import { updateIssue } from "../lib/issue-actions";
import { useWorkspace } from "../sync/use-workspace";

export const Route = createFileRoute("/$ws/issue/$key")({ component: IssueDetail });

function IssueDetail() {
  const { key } = Route.useParams();
  const { sync, workspace, me, openCreate } = useWorkspace();
  const navigate = useNavigate();
  const { data: issues = [], isReady } = useLiveQuery(() => sync.issues);
  const { data: projects = [] } = useLiveQuery(() => sync.projects);
  const { data: members = [] } = useLiveQuery(() => sync.members);
  const { data: comments = [] } = useLiveQuery(() => sync.comments);
  const issue = issues.find((i) => i.key === key);
  const canWrite = workspace.role !== "readonly";
  const back = () => navigate({ to: "/$ws", params: { ws: workspace.slug } });
  useHotkey("escape", back);

  if (!issue) {
    return (
      <div className="flex flex-1 items-center justify-center text-[13px] text-muted">
        {isReady ? `${key} not found` : <Spinner />}
      </div>
    );
  }

  const project = projects.find((p) => p.id === issue.projectId);
  const memberName = (id: string | null) => members.find((m) => m.id === id)?.name;
  const thread = comments
    .filter((c) => c.issueId === issue.id)
    .sort((a, b) => a.createdAt - b.createdAt);
  const children = issues.filter((i) => i.parentId === issue.id).sort(byPriority);
  const parent = issues.find((i) => i.id === issue.parentId);
  const doneChildren = children.filter((c) => c.status === "done").length;
  const set = (patch: Parameters<typeof updateIssue>[2]) => updateIssue(sync, issue.id, patch);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4 text-[13px]">
        <button
          type="button"
          onClick={back}
          className="rounded p-1 text-faint hover:bg-hover hover:text-fg"
          title="Back (Esc)"
        >
          <ArrowLeft className="size-4" />
        </button>
        {project && (
          <Link
            to="/$ws"
            params={{ ws: workspace.slug }}
            search={{ project: project.key }}
            className="flex items-center gap-1.5 text-muted hover:text-fg"
          >
            <ProjectBadge project={project} />
            {project.name}
          </Link>
        )}
        <span className="text-faint">›</span>
        {parent && (
          <>
            <Link
              to="/$ws/issue/$key"
              params={{ ws: workspace.slug, key: parent.key }}
              className="max-w-48 truncate text-muted hover:text-fg"
            >
              {parent.key} {parent.title}
            </Link>
            <span className="text-faint">›</span>
          </>
        )}
        <span className="font-medium">{issue.key}</span>
        <CopyKey value={issue.key} />
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-3xl flex-col gap-6 px-8 py-8">
            <EditableTitle
              value={issue.title}
              disabled={!canWrite}
              onSave={(title) => set({ title })}
            />
            <EditableDescription
              value={issue.description}
              disabled={!canWrite}
              onSave={(description) => set({ description })}
            />

            <section className="flex flex-col gap-1">
              <div className="flex items-center gap-2 text-[12px] font-medium text-muted">
                Sub-issues
                {children.length > 0 && (
                  <span className="text-faint">
                    {doneChildren}/{children.length}
                  </span>
                )}
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => openCreate({ parentId: issue.id, projectId: issue.projectId })}
                    className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-faint hover:bg-hover hover:text-fg"
                  >
                    <Plus className="size-3.5" /> Add
                  </button>
                )}
              </div>
              {children.length > 0 && (
                <div className="mt-1 overflow-hidden rounded-lg border border-line">
                  {children.map((c) => (
                    <Link
                      key={c.id}
                      to="/$ws/issue/$key"
                      params={{ ws: workspace.slug, key: c.key }}
                      className="flex h-9 items-center gap-2.5 border-b border-line/60 px-3 text-[13px] last:border-b-0 hover:bg-hover"
                    >
                      <StatusIcon status={c.status} />
                      <span className="w-14 text-[12px] text-faint">{c.key}</span>
                      <span
                        className={cx(
                          "flex-1 truncate",
                          c.status === "done" && "text-muted line-through",
                        )}
                      >
                        {c.title}
                      </span>
                      <Avatar name={memberName(c.assigneeId)} size={18} />
                    </Link>
                  ))}
                </div>
              )}
            </section>

            <section className="flex flex-col gap-4 border-t border-line pt-6">
              <h3 className="text-[12px] font-medium text-muted">Activity</h3>
              <div className="flex items-center gap-2 text-[12px] text-faint">
                <Avatar name={memberName(issue.createdBy)} size={16} />
                <span>
                  <span className="text-muted">{memberName(issue.createdBy) ?? "Someone"}</span>{" "}
                  created the issue · {timeAgo(issue.createdAt)}
                </span>
              </div>
              {thread.map((c) => (
                <div key={c.id} className="rounded-lg border border-line bg-raised p-3">
                  <div className="mb-1.5 flex items-center gap-2 text-[12px]">
                    <Avatar name={memberName(c.authorId)} size={18} />
                    <span className="font-medium">{memberName(c.authorId) ?? "Someone"}</span>
                    <span className="text-faint" title={new Date(c.createdAt).toLocaleString()}>
                      {timeAgo(c.createdAt)}
                    </span>
                  </div>
                  <Markdown>{c.body}</Markdown>
                </div>
              ))}
              {canWrite && (
                <CommentBox
                  onSubmit={(body) =>
                    reportFailure(
                      sync.comments.insert({
                        id: crypto.randomUUID(),
                        issueId: issue.id,
                        authorId: me.id,
                        body,
                        createdAt: Date.now(),
                      }),
                    )
                  }
                />
              )}
            </section>
          </div>
        </div>

        <aside className="hidden w-64 shrink-0 flex-col gap-5 overflow-y-auto border-l border-line px-5 py-6 lg:flex">
          <Prop label="Status">
            <StatusMenu
              trigger="chip"
              value={issue.status}
              project={project}
              disabled={!canWrite}
              onChange={(status) => set({ status })}
            />
          </Prop>
          <Prop label="Priority">
            <PriorityMenu
              trigger="chip"
              value={issue.priority}
              disabled={!canWrite}
              onChange={(priority) => set({ priority })}
            />
          </Prop>
          <Prop label="Assignee">
            <AssigneeMenu
              trigger="chip"
              value={issue.assigneeId}
              members={members}
              meId={me.id}
              disabled={!canWrite}
              onChange={(assigneeId) => set({ assigneeId })}
            />
          </Prop>
          <Prop label="Due date">
            <DueDateChip
              value={issue.dueDate}
              disabled={!canWrite}
              onChange={(dueDate) => set({ dueDate })}
            />
          </Prop>
          <div className="mt-2 flex flex-col gap-1.5 border-t border-line pt-4 text-[12px] text-faint">
            <span>Created {new Date(issue.createdAt).toLocaleDateString()}</span>
            <span>
              Updated{" "}
              {timeAgo(issue.updatedAt) === "now" ? "just now" : `${timeAgo(issue.updatedAt)} ago`}
            </span>
            <span>Status: {STATUS_LABEL[issue.status]}</span>
          </div>
        </aside>
      </div>
    </div>
  );
}

function Prop({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1.5">
      <span className="text-[11px] font-medium text-faint">{label}</span>
      {children}
    </div>
  );
}

function CopyKey({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      title="Copy ID"
      className="rounded p-1 text-faint hover:bg-hover hover:text-fg"
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

function EditableTitle({
  value,
  disabled,
  onSave,
}: {
  value: string;
  disabled: boolean;
  onSave: (v: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <textarea
      rows={1}
      className="field-sizing-content resize-none bg-transparent text-2xl leading-tight font-semibold outline-none"
      value={draft ?? value}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value.replace(/\n/g, ""))}
      onBlur={() => {
        if (draft !== null && draft.trim() && draft !== value) onSave(draft.trim());
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          setDraft(null);
          e.currentTarget.blur();
          e.stopPropagation();
        }
      }}
    />
  );
}

/** Rendered markdown; click to edit, ⌘↵ or blur to save, Esc to cancel. */
function EditableDescription({
  value,
  disabled,
  onSave,
}: {
  value: string;
  disabled: boolean;
  onSave: (v: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => {
    if (draft !== null && draft !== value) onSave(draft);
    setDraft(null);
  };
  if (draft === null) {
    return (
      <div
        role={disabled ? undefined : "button"}
        tabIndex={disabled ? undefined : 0}
        onClick={() => !disabled && setDraft(value)}
        onKeyDown={(e) => e.key === "Enter" && !disabled && setDraft(value)}
        className={cx(
          "min-h-16 rounded-md",
          !disabled && "-mx-2 cursor-text px-2 py-1 hover:bg-hover/50",
        )}
      >
        {value.trim() ? (
          <Markdown>{value}</Markdown>
        ) : (
          <span className="text-[13.5px] text-faint">
            {disabled ? "No description" : "Add a description…"}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        autoFocus
        className="field-sizing-content min-h-32 font-mono text-[12.5px] leading-relaxed"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
          if (e.key === "Escape") {
            e.stopPropagation();
            setDraft(null);
          }
        }}
      />
      <p className="flex items-center gap-1 text-[11px] text-faint">
        Markdown supported · <Kbd>⌘</Kbd>
        <Kbd>↵</Kbd> to save · <Kbd>Esc</Kbd> to cancel
      </p>
    </div>
  );
}

function CommentBox({ onSubmit }: { onSubmit: (body: string) => void }) {
  const [body, setBody] = useState("");
  const submit = () => {
    if (!body.trim()) return;
    onSubmit(body.trim());
    setBody("");
  };
  return (
    <div className="rounded-lg border border-line bg-raised focus-within:border-accent/60">
      <textarea
        className="field-sizing-content min-h-16 w-full resize-none bg-transparent px-3 pt-3 text-[13px] outline-none placeholder:text-faint"
        placeholder="Leave a comment… (markdown)"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="flex justify-end px-2 pb-2">
        <Button size="sm" variant="primary" disabled={!body.trim()} onClick={submit}>
          Comment
        </Button>
      </div>
    </div>
  );
}
