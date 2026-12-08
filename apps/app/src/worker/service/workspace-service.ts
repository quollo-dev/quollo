import { and, asc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import {
  type Actor,
  type Change,
  type Comment,
  type Entity,
  type EntityRow,
  type Issue,
  type Member,
  type Priority,
  type Project,
  type Snapshot,
  type Status,
  addCommentInput,
  createIssueInput,
  createProjectInput,
  issueKey,
  updateIssueInput,
} from "../../shared/model";
import * as s from "../db/schema";

type DB = DrizzleSqliteDODatabase<typeof s>;

/** How many change-log rows to keep for reconnect catch-up. Older clients reload a snapshot. */
export const CHANGE_LOG_KEEP = 5_000;

export class ServiceError extends Error {
  constructor(
    readonly code: "forbidden" | "not_found" | "invalid" | "conflict",
    message: string,
  ) {
    super(message);
  }
}

/**
 * All workspace business logic. Synchronous: Durable Object SQLite is in-process,
 * and every write runs inside one transaction together with its change-log rows.
 * Callers (WebSocket RPC, MCP, tests) broadcast the returned changes.
 */
export class WorkspaceService {
  constructor(
    private readonly db: DB,
    private readonly now: () => number = Date.now,
  ) {}

  // ---------- reads ----------

  snapshot(): Snapshot {
    return {
      version: this.version(),
      projects: this.db.select().from(s.projects).orderBy(asc(s.projects.key)).all().map(toProject),
      issues: this.issueRows(),
      members: this.db.select().from(s.members).all(),
      comments: this.db.select().from(s.comments).orderBy(asc(s.comments.createdAt)).all(),
    };
  }

  /** Changes after `since`, or `null` if the log no longer reaches back that far (client must reload). */
  changesSince(since: number): Change[] | null {
    const oldest = this.db
      .select({ v: sql<number>`min(${s.changeLog.version})` })
      .from(s.changeLog)
      .get()?.v;
    const current = this.version();
    if (since >= current) return [];
    if (oldest == null || since < oldest - 1) return null;
    return this.db
      .select()
      .from(s.changeLog)
      .where(gt(s.changeLog.version, since))
      .orderBy(asc(s.changeLog.version))
      .all()
      .map((r) => ({ version: r.version, entity: r.entity, op: r.op, row: r.row }) as Change);
  }

  version(): number {
    return (
      this.db
        .select({ v: sql<number>`coalesce(max(${s.changeLog.version}), 0)` })
        .from(s.changeLog)
        .get()?.v ?? 0
    );
  }

  getIssue(idOrKey: string): Issue {
    const issue = this.findIssue(idOrKey);
    if (!issue) throw new ServiceError("not_found", `Issue ${idOrKey} not found`);
    return issue;
  }

  listProjects(): Project[] {
    return this.db.select().from(s.projects).orderBy(asc(s.projects.key)).all().map(toProject);
  }

  /** Newest-updated first. */
  listIssues(): Issue[] {
    return this.issueRows().sort((a, b) => b.updatedAt - a.updatedAt);
  }

  listMembers(): Member[] {
    return this.db.select().from(s.members).all();
  }

  commentsFor(issueId: string): Comment[] {
    return this.db
      .select()
      .from(s.comments)
      .where(eq(s.comments.issueId, issueId))
      .orderBy(asc(s.comments.createdAt))
      .all();
  }

  subIssues(parentId: string): Issue[] {
    return this.issueRows(eq(s.issues.parentId, parentId));
  }

  /** Full-text search over title + description. Returns best matches first. */
  search(query: string, limit = 50): Issue[] {
    const match = toFtsQuery(query);
    if (!match) return [];
    const ids = this.db
      .all<{ id: string }>(
        sql`SELECT issues.id AS id FROM issues_fts JOIN issues ON issues.rowid = issues_fts.rowid
            WHERE issues_fts MATCH ${match} ORDER BY bm25(issues_fts) LIMIT ${limit}`,
      )
      .map((r) => r.id);
    if (ids.length === 0) return [];
    const byId = new Map(this.issueRows(inArray(s.issues.id, ids)).map((i) => [i.id, i]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  // ---------- writes ----------

  /** Upsert the actor's profile into the workspace member list. */
  ensureMember(actor: Actor): Change[] {
    const existing = this.db.select().from(s.members).where(eq(s.members.id, actor.userId)).get();
    if (existing && existing.name === actor.name && existing.avatarUrl === actor.avatarUrl)
      return [];
    return this.tx(() => {
      const row: Member = { id: actor.userId, name: actor.name, avatarUrl: actor.avatarUrl };
      this.db
        .insert(s.members)
        .values(row)
        .onConflictDoUpdate({
          target: s.members.id,
          set: { name: row.name, avatarUrl: row.avatarUrl },
        })
        .run();
      return [this.log("member", "upsert", row)];
    });
  }

  createProject(actor: Actor, raw: unknown): { project: Project; changes: Change[] } {
    requireRole(actor, "admin");
    const input = parse(createProjectInput, raw);
    if (this.db.select().from(s.projects).where(eq(s.projects.key, input.key)).get()) {
      throw new ServiceError("conflict", `Project key ${input.key} is already used`);
    }
    return this.tx(() => {
      const row = {
        id: crypto.randomUUID(),
        key: input.key,
        name: input.name,
        backlogEnabled: input.backlogEnabled,
        nextNumber: 1,
        createdAt: this.now(),
      };
      this.db.insert(s.projects).values(row).run();
      const project = toProject(row);
      return { project, changes: [this.log("project", "upsert", project)] };
    });
  }

  createIssue(actor: Actor, raw: unknown): { issue: Issue; changes: Change[] } {
    requireRole(actor, "user");
    const input = parse(createIssueInput, raw);
    const project = this.db
      .select()
      .from(s.projects)
      .where(eq(s.projects.id, input.projectId))
      .get();
    if (!project) throw new ServiceError("not_found", `Project ${input.projectId} not found`);
    const status = input.status ?? (project.backlogEnabled ? "backlog" : "todo");
    checkStatus(project, status);
    if (input.assigneeId) this.requireMember(input.assigneeId);
    if (input.parentId) this.requireParent(input.parentId, null);
    if (input.id && this.db.select().from(s.issues).where(eq(s.issues.id, input.id)).get()) {
      throw new ServiceError("conflict", `Issue ${input.id} already exists`);
    }

    return this.tx(() => {
      const number = project.nextNumber;
      this.db
        .update(s.projects)
        .set({ nextNumber: number + 1 })
        .where(eq(s.projects.id, project.id))
        .run();
      const at = this.now();
      this.db
        .insert(s.issues)
        .values({
          id: input.id ?? crypto.randomUUID(),
          projectId: project.id,
          number,
          title: input.title,
          description: input.description,
          status,
          priority: input.priority,
          assigneeId: input.assigneeId,
          parentId: input.parentId,
          dueDate: input.dueDate,
          createdBy: actor.userId,
          createdAt: at,
          updatedAt: at,
        })
        .run();
      const issue = this.getIssue(issueKey(project.key, number));
      return { issue, changes: [this.log("issue", "upsert", issue)] };
    });
  }

  updateIssue(actor: Actor, raw: unknown): { issue: Issue; changes: Change[] } {
    requireRole(actor, "user");
    const { id, ...patch } = parse(updateIssueInput, raw);
    const current = this.getIssue(id);
    const project = this.db
      .select()
      .from(s.projects)
      .where(eq(s.projects.id, current.projectId))
      .get()!;
    if (patch.status) checkStatus(project, patch.status);
    if (patch.assigneeId) this.requireMember(patch.assigneeId);
    if (patch.parentId) this.requireParent(patch.parentId, current.id);

    return this.tx(() => {
      this.db
        .update(s.issues)
        .set({ ...patch, updatedAt: this.now() })
        .where(eq(s.issues.id, current.id))
        .run();
      const issue = this.getIssue(current.id);
      return { issue, changes: [this.log("issue", "upsert", issue)] };
    });
  }

  addComment(actor: Actor, raw: unknown): { comment: Comment; changes: Change[] } {
    requireRole(actor, "user");
    const input = parse(addCommentInput, raw);
    const issue = this.getIssue(input.issueId);
    return this.tx(() => {
      const comment: Comment = {
        id: input.id ?? crypto.randomUUID(),
        issueId: issue.id,
        authorId: actor.userId,
        body: input.body,
        createdAt: this.now(),
      };
      this.db.insert(s.comments).values(comment).run();
      return { comment, changes: [this.log("comment", "upsert", comment)] };
    });
  }

  // ---------- internals ----------

  private tx<T extends { changes: Change[] } | Change[]>(fn: () => T): T {
    const result = this.db.transaction(() => fn());
    this.trimLog();
    return result;
  }

  private log<E extends Entity>(entity: E, op: "upsert" | "delete", row: EntityRow[E]): Change {
    const inserted = this.db
      .insert(s.changeLog)
      .values({ entity, entityId: row.id, op, row, at: this.now() })
      .returning({ version: s.changeLog.version })
      .get();
    return { version: inserted.version, entity, op, row } as Change;
  }

  private trimLog() {
    const cutoff = this.version() - CHANGE_LOG_KEEP;
    if (cutoff > 0) this.db.delete(s.changeLog).where(lte(s.changeLog.version, cutoff)).run();
  }

  private findIssue(idOrKey: string): Issue | undefined {
    const m = /^([A-Z][A-Z0-9]{1,9})-(\d+)$/.exec(idOrKey.trim().toUpperCase());
    const where = m
      ? and(eq(s.projects.key, m[1]!), eq(s.issues.number, Number(m[2])))
      : eq(s.issues.id, idOrKey);
    return this.issueRows(where)[0];
  }

  private issueRows(where?: ReturnType<typeof eq>): Issue[] {
    const q = this.db
      .select({ issue: s.issues, projectKey: s.projects.key })
      .from(s.issues)
      .innerJoin(s.projects, eq(s.projects.id, s.issues.projectId));
    return (where ? q.where(where) : q)
      .orderBy(asc(s.projects.key), asc(s.issues.number))
      .all()
      .map(({ issue, projectKey }) => ({
        ...issue,
        key: issueKey(projectKey, issue.number),
        status: issue.status as Status,
        priority: issue.priority as Priority,
      }));
  }

  private requireMember(userId: string) {
    if (!this.db.select().from(s.members).where(eq(s.members.id, userId)).get()) {
      throw new ServiceError("invalid", `User ${userId} is not a member of this workspace`);
    }
  }

  /** Parent must exist, and setting it must not create a cycle. */
  private requireParent(parentId: string, childId: string | null) {
    let cursor: Issue | undefined = this.findIssue(parentId);
    if (!cursor) throw new ServiceError("invalid", `Parent issue ${parentId} not found`);
    for (let depth = 0; cursor && depth < 100; depth++) {
      if (cursor.id === childId)
        throw new ServiceError("invalid", "An issue cannot be its own ancestor");
      cursor = cursor.parentId ? this.findIssue(cursor.parentId) : undefined;
    }
  }
}

const ROLE_RANK = { readonly: 0, user: 1, admin: 2 } as const;

function requireRole(actor: Actor, min: keyof typeof ROLE_RANK) {
  if (ROLE_RANK[actor.role] < ROLE_RANK[min]) {
    throw new ServiceError(
      "forbidden",
      `This action needs the ${min} role (you are ${actor.role})`,
    );
  }
}

function checkStatus(project: { backlogEnabled: boolean; key: string }, status: Status) {
  if (status === "backlog" && !project.backlogEnabled) {
    throw new ServiceError("invalid", `Backlog is disabled in project ${project.key}; use todo`);
  }
}

function parse<T>(
  schema: {
    safeParse(
      v: unknown,
    ):
      | { success: true; data: T }
      | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
  raw: unknown,
): T {
  const r = schema.safeParse(raw);
  if (!r.success) {
    const msg = r.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    throw new ServiceError("invalid", msg);
  }
  return r.data;
}

function toProject(row: typeof s.projects.$inferSelect): Project {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    backlogEnabled: row.backlogEnabled,
    createdAt: row.createdAt,
  };
}

/** Turn free text into a safe FTS5 prefix query: each word quoted, last word prefix-matched. */
function toFtsQuery(input: string): string {
  const words = input.match(/[\p{L}\p{N}_]+/gu) ?? [];
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ");
}
