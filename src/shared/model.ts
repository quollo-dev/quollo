import { z } from "zod";

export const STATUSES = ["backlog", "todo", "in_progress", "done", "canceled"] as const;
export type Status = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<Status, string> = {
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In Progress",
  done: "Done",
  canceled: "Canceled",
};

/** 0 = none, 1 = urgent, 2 = high, 3 = medium, 4 = low (Linear's convention). */
export const PRIORITIES = [0, 1, 2, 3, 4] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = {
  0: "No priority",
  1: "Urgent",
  2: "High",
  3: "Medium",
  4: "Low",
};

export const ROLES = ["readonly", "user", "admin"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABEL: Record<Role, string> = {
  readonly: "Read-only",
  user: "User",
  admin: "Admin",
};

/**
 * WebSocket close codes the workspace sends. AgentClient treats every 4000–4999 code as final and
 * stops reconnecting, so only codes that mean "go away" live there.
 */
export const CLOSE_UNAUTHENTICATED = 4401;
/** Membership was removed while connected: drop local data, don't reconnect. */
export const CLOSE_REVOKED = 4403;
/**
 * The user already has the most sockets a workspace allows open. Outside 4000–4999, so the client
 * keeps retrying with backoff and gets in once another tab closes.
 */
export const CLOSE_TOO_MANY_CONNECTIONS = 3429;
/**
 * Reconnect, which re-runs the session and membership checks (connection too old, or role
 * changed). Outside 4000–4999 so the client does reconnect.
 */
export const CLOSE_REAUTHENTICATE = 3001;

/**
 * How long a socket keeps the role it connected with. The server refuses calls on older sockets;
 * the client reconnects a little before this so that never shows.
 */
export const MAX_CONNECTION_AGE_MS = 60 * 60 * 1000;
/** Error message for a call on a socket past its max age: nothing was done, safe to retry. */
export const CONNECTION_EXPIRED = "Connection expired, reconnecting";

export const RELATION_TYPES = ["blocks", "related", "duplicate"] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

// ---- Rows as they travel to clients ----

export type Member = {
  id: string;
  name: string;
  avatarUrl: string | null;
  /** Left the workspace: still named on old issues and comments, but can't be assigned. */
  removed: boolean;
};

export type Project = {
  id: string;
  key: string;
  name: string;
  backlogEnabled: boolean;
  createdAt: number;
};

export type Issue = {
  id: string;
  projectId: string;
  number: number;
  /** e.g. "QUO-12"; derived, kept on the row so clients and agents never join for it. */
  key: string;
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  assigneeId: string | null;
  parentId: string | null;
  dueDate: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  /** Label ids, kept on the row so clients never join issue_labels. */
  labelIds: string[];
};

export type Label = { id: string; name: string; color: string };

/** `fromId` blocks / relates to / duplicates `toId`. The id is derived from the composite key. */
export type Relation = { id: string; fromId: string; toId: string; type: RelationType };

export const relationId = (fromId: string, type: RelationType, toId: string) =>
  `${fromId}:${type}:${toId}`;

export type Comment = {
  id: string;
  issueId: string;
  authorId: string;
  /** An imported comment's original author, who has no account here; null for native ones. */
  authorName: string | null;
  body: string;
  createdAt: number;
};

export type Entity = "project" | "issue" | "member" | "comment" | "label" | "relation";
export type EntityRow = {
  project: Project;
  issue: Issue;
  member: Member;
  comment: Comment;
  label: Label;
  relation: Relation;
};

export type Change = {
  [E in Entity]: { version: number; entity: E; op: "upsert" | "delete"; row: EntityRow[E] };
}[Entity];

/** The whole workspace minus comments, which clients load per issue. */
export type Snapshot = {
  version: number;
  projects: Project[];
  issues: Issue[];
  members: Member[];
  labels: Label[];
  relations: Relation[];
};

/** Reply to the per-issue comments call; `version` is the workspace version it reflects. */
export type CommentsReply = { version: number; comments: Comment[] };

/** Broadcast frame. The `type` keeps it apart from the Agents SDK's own protocol frames. */
export type ChangeMessage = { type: "quollo:changes"; changes: Change[] };

export type Actor = { userId: string; role: Role; name: string; avatarUrl: string | null };

// ---- Settings (over /api, from the directory) ----

export type MemberWithRole = {
  id: string;
  name: string;
  avatarUrl: string | null;
  role: Role;
};
/** An open invite link: whoever opens `/invite/<token>` before `expiresAt` can join as `role`. */
export type Invite = { token: string; role: Role; expiresAt: number };
/** What an invite link leads to. `memberOf`: the workspace's slug, when the viewer is in it already. */
export type InvitePreview = { name: string; role: Role; memberOf: string | null };
/** An MCP client connected as the user. */
export type ConnectedAgent = { id: string; name: string; connectedAt: number };

// ---- Inputs (shared by WebSocket RPC, MCP tools and the UI) ----

export const projectKeySchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]{1,9}$/, "2–10 chars, uppercase letters/digits, starting with a letter");

/** Accents off ("Équipe" → "Equipe"), so derived keys and slugs keep those letters. */
const stripAccents = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "");

/**
 * A key suggested by a project's name: initials of several words ("My Team" → MT), else the first
 * three letters ("hod" → HOD). Leading digits are skipped ("9 Lives" → L…). Null when the name has
 * too few usable letters to make a valid key.
 */
export function suggestProjectKey(name: string): string | null {
  const key = stripAccents(name)
    .replace(/[^a-zA-Z0-9 ]/g, " ")
    .replace(/^[^a-zA-Z]+/, "")
    .split(/\s+/)
    .filter(Boolean)
    .map((w, _, all) => (all.length > 1 ? w[0] : w.slice(0, 3)))
    .join("")
    .toUpperCase()
    .slice(0, 5);
  return projectKeySchema.safeParse(key).success ? key : null;
}

/** `suggestProjectKey`, or ISS when the name gives none: for callers that can't ask the user. */
export const deriveProjectKey = (name: string): string => suggestProjectKey(name) ?? "ISS";

/** The URL of every visitor's own demo workspace. */
export const DEMO_SLUG = "demo";

/**
 * Never workspace URLs: top-level paths the Worker serves itself (wrangler.jsonc
 * `run_worker_first`), invite links, and the demo.
 */
const RESERVED_SLUGS = new Set([
  "api",
  "auth",
  "mcp",
  "authorize",
  "oauth",
  "agents",
  "invite",
  DEMO_SLUG,
]);

/** A workspace's URL segment: /acme-corp. Unique across the whole instance. */
export const workspaceSlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,38}$/, "lowercase letters, digits and dashes")
  .refine((s) => !RESERVED_SLUGS.has(s), "That URL is reserved");

/** Leaves room for a "-xxxx" suffix inside the 39-character slug limit. */
const SLUG_BASE_MAX = 34;

/** A slug from free text ("Acme Corp" → acme-corp); null when too little is left or it's reserved. */
export function suggestSlug(text: string): string | null {
  const slug = stripAccents(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SLUG_BASE_MAX)
    .replace(/^-+|-+$/g, "");
  return slug.length >= 2 && !RESERVED_SLUGS.has(slug) ? slug : null;
}

/** `suggestSlug`, or "workspace": for callers that can't ask the user. */
export const slugify = (text: string): string => suggestSlug(text) ?? "workspace";

export const createProjectInput = z.object({
  key: projectKeySchema,
  name: z.string().trim().min(1).max(100),
  backlogEnabled: z.boolean().default(true),
});

export const updateProjectInput = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(100).optional(),
  /** Turning Backlog off moves the project's Backlog issues to Todo. */
  backlogEnabled: z.boolean().optional(),
});

export const workspaceNameSchema = z.string().trim().min(1).max(80);

/** How long an invite link can last, in hours. */
export const INVITE_HOURS = [1, 12, 168] as const;
export type InviteHours = (typeof INVITE_HOURS)[number];
export const DEFAULT_INVITE_HOURS: InviteHours = 12;

export const createInviteInput = z.object({
  role: z.enum(ROLES).default("user"),
  hours: z.union(INVITE_HOURS.map((h) => z.literal(h))).default(DEFAULT_INVITE_HOURS),
});

/** Field sizes: Jira's 255-character titles, GitHub's 65,536-character descriptions. */
export const MAX_TITLE = 255;
export const MAX_DESCRIPTION = 65_536;
export const MAX_COMMENT = 10_000;
export const MAX_LABELS_PER_ISSUE = 10;

/** Ends every "limit reached" message, so people and agents know how to ask for more. */
export const LIMIT_HELP =
  "Need more? Open an issue: https://github.com/quollo-dev/quollo/issues/new";

export const dueDateSchema = z.iso.date().nullable();

/** An id or an issue key (QUO-12). Bounded: ids are UUIDs, keys are at most 20 characters. */
const ref = z.string().min(1).max(64);

export const createIssueInput = z.object({
  /** Optional client-generated id, so optimistic rows keep their identity. */
  id: z.uuid().optional(),
  projectId: ref,
  title: z.string().trim().min(1).max(MAX_TITLE),
  description: z.string().max(MAX_DESCRIPTION).default(""),
  status: z.enum(STATUSES).optional(),
  priority: z.union(PRIORITIES.map((p) => z.literal(p))).default(0),
  assigneeId: ref.nullable().default(null),
  parentId: ref.nullable().default(null),
  dueDate: dueDateSchema.default(null),
  labelIds: z.array(ref).max(MAX_LABELS_PER_ISSUE).default([]),
});

export const updateIssueInput = z.object({
  id: ref,
  title: z.string().trim().min(1).max(MAX_TITLE).optional(),
  description: z.string().max(MAX_DESCRIPTION).optional(),
  status: z.enum(STATUSES).optional(),
  priority: z.union(PRIORITIES.map((p) => z.literal(p))).optional(),
  assigneeId: ref.nullable().optional(),
  parentId: ref.nullable().optional(),
  dueDate: dueDateSchema.optional(),
  labelIds: z.array(ref).max(MAX_LABELS_PER_ISSUE).optional(),
});

export const addCommentInput = z.object({
  id: z.uuid().optional(),
  issueId: ref,
  body: z.string().trim().min(1).max(MAX_COMMENT),
});

export const idInput = z.object({ id: ref });

/** Fixed label palette; new labels get a colour from a hash of their name. */
export const LABEL_COLORS = [
  "#eb5757",
  "#f2994a",
  "#f2c94c",
  "#4cb782",
  "#26b5ce",
  "#5e6ad2",
  "#9b51e0",
  "#e255a1",
  "#8a8f98",
] as const;

export function labelColor(name: string): string {
  let h = 0;
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return LABEL_COLORS[Math.abs(h) % LABEL_COLORS.length]!;
}

const labelName = z.string().trim().min(1).max(50);
const labelColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a #rrggbb colour");

export const createLabelInput = z.object({
  id: z.uuid().optional(),
  name: labelName,
  color: labelColorSchema.optional(),
});

export const updateLabelInput = z.object({
  id: ref,
  name: labelName.optional(),
  color: labelColorSchema.optional(),
});

export const relationInput = z.object({
  fromId: ref,
  toId: ref,
  type: z.enum(RELATION_TYPES),
});

/** Issues one `importIssues` call takes. */
export const MAX_IMPORT_BATCH = 100;
/** Every imported issue gets this label, so an import can be found (and cleaned up) later. */
export const IMPORT_LABEL = "Migrated";

const sourceRef = z.string().trim().min(1).max(64);
const isoDateTime = z.iso.datetime({ offset: true });

export const IMPORT_RELATION_TYPES = ["blocks", "blocked_by", "related", "duplicate_of"] as const;

export const importIssuesInput = z.object({
  /** Project key, e.g. HOD. */
  project: z.string().trim().min(1).max(10).describe("Project key to import into, e.g. HOD"),
  issues: z
    .array(
      z.object({
        ref: sourceRef.describe("The issue's key in the source tracker, e.g. KIL-12"),
        title: z.string().trim().min(1).max(MAX_TITLE),
        description: z.string().max(MAX_DESCRIPTION).default(""),
        status: z.enum(STATUSES).optional(),
        priority: z.union(PRIORITIES.map((p) => z.literal(p))).default(0),
        dueDate: dueDateSchema.default(null),
        labels: z
          .array(z.string().trim().min(1).max(50))
          .max(MAX_LABELS_PER_ISSUE - 1)
          .default([])
          .describe("Label names; missing labels are created"),
        createdAt: isoDateTime.optional().describe("Original creation time, ISO 8601"),
        updatedAt: isoDateTime.optional().describe("Original last update; defaults to createdAt"),
        parent: sourceRef.nullable().optional().describe("Parent's ref, or null for none"),
        relations: z
          .array(z.object({ type: z.enum(IMPORT_RELATION_TYPES), ref: sourceRef }))
          .max(100)
          .default([])
          .describe("Links to other issues by ref, phrased from this issue's side"),
        comments: z
          .array(
            z.object({
              author: z.string().trim().min(1).max(100),
              body: z.string().trim().min(1).max(MAX_COMMENT),
              createdAt: isoDateTime,
            }),
          )
          .max(100)
          .default([])
          .describe("Oldest first is fine; each keeps its original author name and date"),
      }),
    )
    .min(1)
    .max(MAX_IMPORT_BATCH),
});

export type ImportIssuesInput = z.input<typeof importIssuesInput>;
/** One imported issue: its source ref, its key here, and whether this call created it. */
export type ImportedIssue = { ref: string; key: string; created: boolean };

export type CreateProjectInput = z.input<typeof createProjectInput>;
export type UpdateProjectInput = z.input<typeof updateProjectInput>;
export type CreateIssueInput = z.input<typeof createIssueInput>;
export type UpdateIssueInput = z.input<typeof updateIssueInput>;
export type AddCommentInput = z.input<typeof addCommentInput>;
export type CreateLabelInput = z.input<typeof createLabelInput>;
export type UpdateLabelInput = z.input<typeof updateLabelInput>;
export type RelationInput = z.input<typeof relationInput>;

export const issueKey = (projectKey: string, number: number) => `${projectKey}-${number}`;
