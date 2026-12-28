import { eq } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Ellipsis, Plus, Trash2, X } from "lucide-react";
import { Fragment, useState } from "react";
import {
  MAX_COMMENT,
  MAX_DESCRIPTION,
  MAX_TITLE,
  STATUS_LABEL,
  type Issue,
  type Relation,
} from "../../shared/model";
import { ConfirmDialog } from "../components/confirm";
import { StatusIcon } from "../components/icons";
import { BlockedIcon } from "../components/issue-views";
import {
  AssigneeMenu,
  DueDateChip,
  LabelMenu,
  PriorityMenu,
  ProjectBadge,
  RELATION_KIND_LABEL,
  RelationMenu,
  type RelationKind,
  StatusMenu,
  byPriority,
} from "../components/issue-fields";
import { Menu } from "../components/menu";
import { Markdown } from "../components/markdown";
import { reportFailure } from "../components/toast";
import {
  Avatar,
  Button,
  CopyButton,
  Kbd,
  MOD,
  Spinner,
  Textarea,
  cx,
  timeAgo,
} from "../components/ui";
import { useHotkey } from "../lib/hotkeys";
import {
  addRelation,
  deleteIssue,
  removeRelation,
  toggleLabel,
  updateIssue,
} from "../lib/issue-actions";
import {
  useBlockedIssueIds,
  useChildren,
  useIssueById,
  useIssuesByIds,
  useRelationsOf,
} from "../sync/queries";
import {
  useCaughtUp,
  useConnectionStatus,
  useIssueComments,
  useWorkspace,
} from "../sync/use-workspace";

export const Route = createFileRoute("/$ws/issue/$key")({ component: IssueDetail });

function IssueDetail() {
  const { key } = Route.useParams();
  const { sync, workspace, me, openCreate } = useWorkspace();
  const navigate = useNavigate();
  // Each query is kept up to date incrementally; an unrelated issue changing re-renders nothing.
  const caughtUp = useCaughtUp(sync);
  const connection = useConnectionStatus(sync);
  const { data: issue } = useLiveQuery({
    query: (q) =>
      q
        .from({ i: sync.issues })
        .where(({ i }) => eq(i.key, key))
        .findOne(),
  });
  const { data: projects = [] } = useLiveQuery(() => sync.projects);
  const { data: members = [] } = useLiveQuery(() => sync.members);
  const { data: labels = [] } = useLiveQuery(() => sync.labels);
  const thread = useIssueComments(sync, issue?.id);
  const children = useChildren(sync, issue?.id);
  const parent = useIssueById(sync, issue?.parentId);
  const relations = useRelationsOf(sync, issue?.id);
  const others = useIssuesByIds(
    sync,
    relations.map((r) => (r.fromId === issue?.id ? r.toId : r.fromId)),
  );
  const blocked = useBlockedIssueIds(sync);
  const canWrite = workspace.role !== "readonly";
  const isAdmin = workspace.role === "admin";
  const [confirmDelete, setConfirmDelete] = useState(false);
  const back = () => navigate({ to: "/$ws", params: { ws: workspace.slug } });
  useHotkey("escape", () => {
    if (!confirmDelete) void back();
  });

  const backButton = (
    <button
      type="button"
      onClick={back}
      className="rounded p-1 text-faint max-md:-ml-2 max-md:p-2 hover:bg-hover hover:text-fg"
      title="Back (Esc)"
      aria-label="Back"
    >
      <ArrowLeft className="size-4" />
    </button>
  );

  if (!issue) {
    return (
      <div className="relative flex flex-1 items-center justify-center text-[13px] text-muted max-md:px-14 max-md:text-center">
        <div className="absolute top-2 left-4 md:hidden">{backButton}</div>
        {/* The local copy may predate this issue: only trust "not found" once caught up. */}
        {caughtUp ? (
          `${key} not found`
        ) : connection === "offline" ? (
          `${key} isn't in the offline copy. It will load once you're back online.`
        ) : (
          <Spinner />
        )}
      </div>
    );
  }

  const project = projects.find((p) => p.id === issue.projectId);
  const memberName = (id: string | null) => members.find((m) => m.id === id)?.name;
  const subIssues = children.toSorted(byPriority);
  const doneChildren = children.filter((c) => c.status === "done").length;
  const set = (patch: Parameters<typeof updateIssue>[2]) => updateIssue(sync, issue.id, patch);
  const isBlocked = blocked.has(issue.id);
  const relationGroups = groupRelations(issue.id, relations, others);
  /** Beside the text on a wide screen, under the title otherwise. */
  const properties: { label: string; control: React.ReactNode }[] = [
    {
      label: "Status",
      control: (
        <StatusMenu
          trigger="chip"
          value={issue.status}
          project={project}
          disabled={!canWrite}
          onChange={(status) => set({ status })}
        />
      ),
    },
    {
      label: "Priority",
      control: (
        <PriorityMenu
          trigger="chip"
          value={issue.priority}
          disabled={!canWrite}
          onChange={(priority) => set({ priority })}
        />
      ),
    },
    {
      label: "Assignee",
      control: (
        <AssigneeMenu
          trigger="chip"
          value={issue.assigneeId}
          members={members}
          meId={me.id}
          disabled={!canWrite}
          onChange={(assigneeId) => set({ assigneeId })}
        />
      ),
    },
    {
      label: "Labels",
      control: (
        <LabelMenu
          trigger="chip"
          value={issue.labelIds}
          labels={labels}
          disabled={!canWrite}
          onToggle={(labelId) => toggleLabel(sync, issue.id, labelId)}
          onCreate={(name) => sync.createLabel(name)}
        />
      ),
    },
    {
      label: "Due date",
      control: (
        <DueDateChip
          value={issue.dueDate}
          disabled={!canWrite}
          onChange={(dueDate) => set({ dueDate })}
        />
      ),
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4 text-[13px]">
        {backButton}
        {project && (
          <Link
            to="/$ws"
            params={{ ws: workspace.slug }}
            search={{ project: project.key }}
            className="flex items-center gap-1.5 text-muted hover:text-fg"
          >
            <ProjectBadge project={project} />
            <span className="max-md:hidden">{project.name}</span>
          </Link>
        )}
        <span className="text-faint">›</span>
        {parent && (
          <>
            <Link
              to="/$ws/issue/$key"
              params={{ ws: workspace.slug, key: parent.key }}
              className="max-w-48 truncate text-muted max-md:min-w-0 hover:text-fg"
            >
              {parent.key} {parent.title}
            </Link>
            <span className="text-faint">›</span>
          </>
        )}
        <span className="font-medium whitespace-nowrap">{issue.key}</span>
        <CopyButton value={issue.key} title="Copy ID" />
        {canWrite && (
          <span className="ml-auto max-md:flex">
            <Menu<"delete">
              align="end"
              placeholder="Issue actions…"
              onSelect={() => setConfirmDelete(true)}
              items={[
                { value: "delete", label: "Delete issue…", icon: <Trash2 className="size-3.5" /> },
              ]}
              trigger={(open) => (
                <button
                  type="button"
                  title="Issue actions"
                  onClick={open}
                  className="rounded p-1 text-faint max-md:-mr-2 max-md:p-2 hover:bg-hover hover:text-fg"
                >
                  <Ellipsis className="size-4" />
                </button>
              )}
            />
          </span>
        )}
      </header>
      {confirmDelete && (
        <ConfirmDialog
          title={`Delete ${issue.key}?`}
          body={
            <>
              “{issue.title}” will be permanently deleted with its comments, labels and relations.
              {children.length > 0 && " Its sub-issues are kept and lose their parent."}
            </>
          }
          confirmLabel="Delete issue"
          onConfirm={() => {
            deleteIssue(sync, issue.id);
            void back();
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-3xl flex-col gap-6 px-8 py-8 max-md:px-4 max-md:py-5">
            <EditableTitle
              value={issue.title}
              disabled={!canWrite}
              onSave={(title) => set({ title })}
            />
            <div className="-mt-2 flex flex-wrap items-center gap-1.5 lg:hidden">
              {properties.map(({ label, control }) => (
                <Fragment key={label}>{control}</Fragment>
              ))}
            </div>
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
                  {subIssues.map((c) => (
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

            <section className="flex flex-col gap-1">
              <div className="flex items-center gap-2 text-[12px] font-medium text-muted">
                Relations
                {isBlocked && <BlockedIcon />}
                {canWrite && (
                  <RelationMenu
                    issue={issue}
                    collection={sync.issues}
                    onAdd={(kind, otherId) => addRelation(sync, issue.id, kind, otherId)}
                  />
                )}
              </div>
              {relationGroups.map((g) => (
                <div key={g.kind} className="mt-1 flex flex-col gap-1">
                  <span className="text-[11px] text-faint">{RELATION_KIND_LABEL[g.kind]}</span>
                  <div className="overflow-hidden rounded-lg border border-line">
                    {g.items.map(({ relation, other }) => (
                      <div
                        key={relation.id}
                        className="group flex h-9 items-center gap-2.5 border-b border-line/60 px-3 text-[13px] last:border-b-0 hover:bg-hover"
                      >
                        <StatusIcon status={other.status} />
                        <Link
                          to="/$ws/issue/$key"
                          params={{ ws: workspace.slug, key: other.key }}
                          className="flex min-w-0 flex-1 items-center gap-2.5"
                        >
                          <span className="w-14 shrink-0 text-[12px] text-faint">{other.key}</span>
                          <span
                            className={cx(
                              "truncate",
                              (other.status === "done" || other.status === "canceled") &&
                                "text-muted line-through",
                            )}
                          >
                            {other.title}
                          </span>
                        </Link>
                        {canWrite && (
                          <button
                            type="button"
                            title="Remove relation"
                            onClick={() => removeRelation(sync, relation)}
                            className="rounded p-0.5 text-faint opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 hover:bg-hover hover:text-fg"
                          >
                            <X className="size-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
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
                <div key={c.id} className="group rounded-lg border border-line bg-raised p-3">
                  <div className="mb-1.5 flex items-center gap-2 text-[12px]">
                    <Avatar name={c.authorName ?? memberName(c.authorId)} size={18} />
                    <span className="font-medium">
                      {c.authorName ?? memberName(c.authorId) ?? "Someone"}
                    </span>
                    {c.authorName && (
                      <span className="text-faint" title="Imported from another tracker">
                        imported
                      </span>
                    )}
                    <span className="text-faint" title={new Date(c.createdAt).toLocaleString()}>
                      {timeAgo(c.createdAt)}
                    </span>
                    {canWrite && (c.authorId === me.id || isAdmin) && (
                      <button
                        type="button"
                        title="Delete comment"
                        onClick={() => reportFailure(sync.comments.delete(c.id))}
                        className="ml-auto rounded p-1 text-faint opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 hover:bg-hover hover:text-red-400 focus:opacity-100"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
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
                        authorName: null,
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
          {properties.map(({ label, control }) => (
            <Prop key={label} label={label}>
              {control}
            </Prop>
          ))}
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

const RELATION_ORDER: RelationKind[] = ["blocked_by", "blocks", "related", "duplicate_of"];

/** Relations touching `issueId`, phrased from its side and grouped in display order. */
function groupRelations(issueId: string, relations: Relation[], issueById: Map<string, Issue>) {
  const groups = new Map<RelationKind, { relation: Relation; other: Issue }[]>();
  for (const r of relations) {
    if (r.fromId !== issueId && r.toId !== issueId) continue;
    const outgoing = r.fromId === issueId;
    const other = issueById.get(outgoing ? r.toId : r.fromId);
    if (!other) continue;
    const kind: RelationKind =
      r.type === "blocks"
        ? outgoing
          ? "blocks"
          : "blocked_by"
        : r.type === "duplicate"
          ? "duplicate_of"
          : "related";
    // Incoming "duplicate" means the other issue duplicates this one; show it under Related.
    const k: RelationKind = r.type === "duplicate" && !outgoing ? "related" : kind;
    groups.set(k, [...(groups.get(k) ?? []), { relation: r, other }]);
  }
  return RELATION_ORDER.flatMap((kind) => {
    const items = groups.get(kind);
    return items ? [{ kind, items }] : [];
  });
}

function Prop({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1.5">
      <span className="text-[11px] font-medium text-faint">{label}</span>
      {children}
    </div>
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
      maxLength={MAX_TITLE}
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
        maxLength={MAX_DESCRIPTION}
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
      <p className="flex items-center gap-1 text-[11px] text-faint max-md:hidden">
        Markdown supported · <Kbd>{MOD}</Kbd>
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
        maxLength={MAX_COMMENT}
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
