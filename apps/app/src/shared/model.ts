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

export const RELATION_TYPES = ["blocks", "related", "duplicate"] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

// ---- Rows as they travel to clients ----

export type Member = { id: string; name: string; avatarUrl: string | null };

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
};

export type Comment = {
  id: string;
  issueId: string;
  authorId: string;
  body: string;
  createdAt: number;
};

export type Entity = "project" | "issue" | "member" | "comment";
export type EntityRow = { project: Project; issue: Issue; member: Member; comment: Comment };

export type Change = {
  [E in Entity]: { version: number; entity: E; op: "upsert" | "delete"; row: EntityRow[E] };
}[Entity];

export type Snapshot = {
  version: number;
  projects: Project[];
  issues: Issue[];
  members: Member[];
  comments: Comment[];
};

/** Broadcast frame. The `type` keeps it apart from the Agents SDK's own protocol frames. */
export type ChangeMessage = { type: "quolo:changes"; changes: Change[] };

export type Actor = { userId: string; role: Role; name: string; avatarUrl: string | null };

// ---- Inputs (shared by WebSocket RPC, MCP tools and the UI) ----

export const projectKeySchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]{1,9}$/, "2–10 chars, uppercase letters/digits, starting with a letter");

export const createProjectInput = z.object({
  key: projectKeySchema,
  name: z.string().trim().min(1).max(100),
  backlogEnabled: z.boolean().default(true),
});

export const dueDateSchema = z.iso.date().nullable();

export const createIssueInput = z.object({
  /** Optional client-generated id, so optimistic rows keep their identity. */
  id: z.uuid().optional(),
  projectId: z.string().min(1),
  title: z.string().trim().min(1).max(500),
  description: z.string().max(100_000).default(""),
  status: z.enum(STATUSES).optional(),
  priority: z.union(PRIORITIES.map((p) => z.literal(p))).default(0),
  assigneeId: z.string().nullable().default(null),
  parentId: z.string().nullable().default(null),
  dueDate: dueDateSchema.default(null),
});

export const updateIssueInput = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1).max(500).optional(),
  description: z.string().max(100_000).optional(),
  status: z.enum(STATUSES).optional(),
  priority: z.union(PRIORITIES.map((p) => z.literal(p))).optional(),
  assigneeId: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  dueDate: dueDateSchema.optional(),
});

export const addCommentInput = z.object({
  id: z.uuid().optional(),
  issueId: z.string().min(1),
  body: z.string().trim().min(1).max(50_000),
});

export type CreateProjectInput = z.input<typeof createProjectInput>;
export type CreateIssueInput = z.input<typeof createIssueInput>;
export type UpdateIssueInput = z.input<typeof updateIssueInput>;
export type AddCommentInput = z.input<typeof addCommentInput>;

export const issueKey = (projectKey: string, number: number) => `${projectKey}-${number}`;
