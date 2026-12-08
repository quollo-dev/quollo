import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// Per-workspace database (one Durable Object = one workspace).

export const members = sqliteTable("members", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  avatarUrl: text("avatar_url"),
});

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  backlogEnabled: integer("backlog_enabled", { mode: "boolean" }).notNull().default(true),
  nextNumber: integer("next_number").notNull().default(1),
  createdAt: integer("created_at").notNull(),
});

export const issues = sqliteTable(
  "issues",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: text("status").notNull(),
    priority: integer("priority").notNull().default(0),
    assigneeId: text("assignee_id").references(() => members.id),
    parentId: text("parent_id"),
    dueDate: text("due_date"),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("issues_project_number").on(t.projectId, t.number),
    index("issues_parent").on(t.parentId),
  ],
);

export const labels = sqliteTable("labels", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  color: text("color").notNull(),
});

export const issueLabels = sqliteTable(
  "issue_labels",
  {
    issueId: text("issue_id").notNull(),
    labelId: text("label_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.labelId] })],
);

export const issueRelations = sqliteTable(
  "issue_relations",
  {
    fromId: text("from_id").notNull(),
    toId: text("to_id").notNull(),
    type: text("type").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.fromId, t.toId, t.type] }),
    index("issue_relations_to").on(t.toId),
  ],
);

export const comments = sqliteTable(
  "comments",
  {
    id: text("id").primaryKey(),
    issueId: text("issue_id").notNull(),
    authorId: text("author_id").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("comments_issue").on(t.issueId)],
);

export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
    issueId: text("issue_id"),
    actorId: text("actor_id"),
    readAt: integer("read_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("notifications_user").on(t.userId, t.readAt)],
);

/** Ordered log of row changes, used for reconnect catch-up. Trimmed to the newest N rows. */
export const changeLog = sqliteTable("change_log", {
  version: integer("version").primaryKey({ autoIncrement: true }),
  entity: text("entity").notNull(),
  entityId: text("entity_id").notNull(),
  op: text("op").notNull(),
  row: text("row", { mode: "json" }).notNull(),
  at: integer("at")
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
});
