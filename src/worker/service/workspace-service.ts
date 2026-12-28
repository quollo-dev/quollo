import {
  type SQL,
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import {
  type Actor,
  type Change,
  type Comment,
  type Entity,
  type EntityRow,
  type ImportedIssue,
  type Issue,
  type Label,
  type Member,
  type Priority,
  type Project,
  type Relation,
  type RelationType,
  type Snapshot,
  type Status,
  IMPORT_LABEL,
  LIMIT_HELP,
  addCommentInput,
  createIssueInput,
  createLabelInput,
  createProjectInput,
  idInput,
  importIssuesInput,
  issueKey,
  labelColor,
  relationId,
  relationInput,
  updateIssueInput,
  updateLabelInput,
  updateProjectInput,
} from "../../shared/model";
import * as s from "../db/schema";

type DB = DrizzleSqliteDODatabase<typeof s>;

/** Filters for `findIssues`. `assigneeId: null` means unassigned; `undefined` means any. */
export type IssueFilter = {
  query?: string;
  status?: Status;
  assigneeId?: string | null;
  projectId?: string;
  limit: number;
  offset?: number;
};

/** A page of `findIssues`. `total` stops at `MAX_ISSUE_TOTAL`; `totalCapped` says it did. */
export type IssuePage = { issues: Issue[]; total: number; totalCapped: boolean; hasMore: boolean };

/** `findIssues` counts matches up to this many. */
export const MAX_ISSUE_TOTAL = 1000;

/** How many change-log rows to keep for reconnect catch-up. Older clients reload a snapshot. */
export const CHANGE_LOG_KEEP = 5_000;

/** Search input past these is ignored. */
export const MAX_QUERY_LENGTH = 200;
const MAX_QUERY_WORDS = 16;
/** Shortest last word searched as a prefix: matches the FTS `prefix='2 3'` index. */
const MIN_PREFIX = 2;

/**
 * Issue columns without `seq`, the internal FTS key, and `sourceRef`, which only imports use:
 * neither leaves the database.
 */
const { seq: _seq, sourceRef: _sourceRef, ...issueColumns } = getTableColumns(s.issues);
/** Comment columns without `seq`, likewise internal. */
const { seq: _cseq, ...commentColumns } = getTableColumns(s.comments);

/**
 * How much one workspace may hold. Hard caps: a write that would pass one is refused, and deleting
 * frees room again. There is no cap on issues as such: storage decides how many fit.
 */
export const LIMITS = {
  projects: 50,
  labels: 200,
  commentsPerIssue: 100,
  subIssuesPerParent: 100,
  relationsPerIssue: 100,
  /** Levels of nesting, a top-level issue being level 1. */
  subIssueDepth: 5,
  /** Thousands of text-only issues; a real team's workspace stays well under it. */
  storageBytes: 10 * 1024 * 1024,
  /** Each entry copies its whole row, so a count alone would let long descriptions fill storage. */
  changeLogBytes: 1024 * 1024,
};
export type Limits = typeof LIMITS;

/** A change-log entry's size in bytes (`length` of TEXT counts characters). */
const logRowBytes = sql<number>`length(CAST(${s.changeLog.row} AS BLOB))`;

export class ServiceError extends Error {
  constructor(
    readonly code:
      | "forbidden"
      | "not_found"
      | "invalid"
      | "conflict"
      | "rate_limited"
      | "limit_reached",
    message: string,
  ) {
    super(message);
  }
}

export type ServiceOptions = {
  now?: () => number;
  limits?: Limits;
  /** Bytes the workspace's SQLite database takes up (`ctx.storage.sql.databaseSize`). */
  storageBytes?: () => number;
  /** Where `findIssues` stops counting. Tests lower it. */
  maxTotal?: number;
};

/**
 * All workspace business logic. Synchronous: Durable Object SQLite is in-process,
 * and every write runs inside one transaction together with its change-log rows.
 * Callers (WebSocket RPC, MCP, tests) broadcast the returned changes.
 * Being single-threaded, a count and the insert after it can't race, so the limits are exact.
 */
export class WorkspaceService {
  private readonly now: () => number;
  private readonly limits: Limits;
  private readonly storageBytes: () => number;
  private readonly maxTotal: number;
  /** Size of the change log's rows, counted once and then kept up to date; undefined = unknown. */
  private logBytes: number | undefined;

  constructor(
    private readonly db: DB,
    opts: ServiceOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.limits = opts.limits ?? LIMITS;
    this.storageBytes = opts.storageBytes ?? (() => 0);
    this.maxTotal = opts.maxTotal ?? MAX_ISSUE_TOTAL;
  }

  // ---------- reads ----------

  /** Everything a client needs to render, except comments: those load per issue (`commentsFor`). */
  snapshot(): Snapshot {
    return {
      version: this.version(),
      projects: this.db.select().from(s.projects).orderBy(asc(s.projects.key)).all().map(toProject),
      issues: this.issueRows(),
      members: this.db.select().from(s.members).all(),
      labels: this.listLabels(),
      relations: this.db.select().from(s.issueRelations).all().map(toRelation),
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
    return this.issueRows().toSorted((a, b) => b.updatedAt - a.updatedAt);
  }

  listMembers(): Member[] {
    return this.db.select().from(s.members).all();
  }

  commentsFor(issueId: string): Comment[] {
    return this.db
      .select(commentColumns)
      .from(s.comments)
      .where(eq(s.comments.issueId, issueId))
      .orderBy(asc(s.comments.createdAt), asc(s.comments.seq))
      .all();
  }

  listLabels(): Label[] {
    return this.db
      .select()
      .from(s.labels)
      .orderBy(asc(sql`lower(${s.labels.name})`))
      .all();
  }

  /** Relations touching an issue, in either direction. */
  relationsFor(issueId: string): Relation[] {
    return this.db
      .select()
      .from(s.issueRelations)
      .where(or(eq(s.issueRelations.fromId, issueId), eq(s.issueRelations.toId, issueId)))
      .all()
      .map(toRelation);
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
        sql`SELECT issues.id AS id FROM issues_fts JOIN issues ON issues.seq = issues_fts.rowid
            WHERE issues_fts MATCH ${match} ORDER BY bm25(issues_fts) LIMIT ${limit}`,
      )
      .map((r) => r.id);
    if (ids.length === 0) return [];
    const byId = new Map(this.issueRows(inArray(s.issues.id, ids)).map((i) => [i.id, i]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  /**
   * Issues matching an optional full-text `query` and filters, best match first (newest-updated
   * first without a query). Filters run in SQL, so `total` counts every match, not just this page,
   * up to `MAX_ISSUE_TOTAL`.
   * `assigneeId: null` means unassigned.
   */
  findIssues(filter: IssueFilter): IssuePage {
    const where: SQL[] = [];
    let from = sql`issues`;
    let order = sql`issues.updated_at DESC, issues.id DESC`;
    if (filter.query !== undefined) {
      const match = toFtsQuery(filter.query);
      if (!match) return { issues: [], total: 0, totalCapped: false, hasMore: false };
      from = sql`issues_fts JOIN issues ON issues.seq = issues_fts.rowid`;
      where.push(sql`issues_fts MATCH ${match}`);
      order = sql`bm25(issues_fts), issues.id`;
    }
    if (filter.status) where.push(sql`issues.status = ${filter.status}`);
    if (filter.assigneeId === null) where.push(sql`issues.assignee_id IS NULL`);
    else if (filter.assigneeId !== undefined)
      where.push(sql`issues.assignee_id = ${filter.assigneeId}`);
    if (filter.projectId) where.push(sql`issues.project_id = ${filter.projectId}`);
    const cond = where.length > 0 ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``;

    // Counting stops past the cap, so a broad filter costs at most that many index reads.
    const counted =
      this.db.get<{ n: number }>(
        sql`SELECT count(*) AS n FROM (SELECT 1 FROM ${from} ${cond} LIMIT ${this.maxTotal + 1})`,
      )?.n ?? 0;
    const total = Math.min(counted, this.maxTotal);
    const totalCapped = counted > this.maxTotal;
    // One extra row says whether another page exists, without relying on the capped total.
    const ids = this.db
      .all<{ id: string }>(
        sql`SELECT issues.id AS id FROM ${from} ${cond} ORDER BY ${order}
            LIMIT ${filter.limit + 1} OFFSET ${filter.offset ?? 0}`,
      )
      .map((r) => r.id);
    const hasMore = ids.length > filter.limit;
    if (hasMore) ids.pop();
    if (ids.length === 0) return { issues: [], total, totalCapped, hasMore };
    const byId = new Map(this.issueRows(inArray(s.issues.id, ids)).map((i) => [i.id, i]));
    return { issues: ids.flatMap((id) => byId.get(id) ?? []), total, totalCapped, hasMore };
  }

  /** One page of an issue's comments, newest first; `total` counts all of them. */
  commentsPage(
    issueId: string,
    page: { limit: number; offset?: number },
  ): { comments: Comment[]; total: number } {
    const total =
      this.db
        .select({ n: sql<number>`count(*)` })
        .from(s.comments)
        .where(eq(s.comments.issueId, issueId))
        .get()?.n ?? 0;
    const comments = this.db
      .select(commentColumns)
      .from(s.comments)
      .where(eq(s.comments.issueId, issueId))
      // seq breaks same-millisecond ties in insertion order.
      .orderBy(desc(s.comments.createdAt), desc(s.comments.seq))
      .limit(page.limit)
      .offset(page.offset ?? 0)
      .all();
    return { comments, total };
  }

  /** Keys (QUO-12) of the given issue ids; ids that don't exist are left out. */
  issueKeys(ids: string[]): Record<string, string> {
    if (ids.length === 0) return {};
    const rows = this.db
      .select({ id: s.issues.id, number: s.issues.number, projectKey: s.projects.key })
      .from(s.issues)
      .innerJoin(s.projects, eq(s.projects.id, s.issues.projectId))
      .where(inArray(s.issues.id, ids))
      .all();
    return Object.fromEntries(rows.map((r) => [r.id, issueKey(r.projectKey, r.number)]));
  }

  // ---------- writes ----------

  /** Whether `userId` was a member and is marked as gone. */
  isRemoved(userId: string): boolean {
    const row = this.db.select().from(s.members).where(eq(s.members.id, userId)).get();
    return row?.removed ?? false;
  }

  /** Upsert the actor's profile into the workspace member list. */
  ensureMember(actor: Actor): Change[] {
    const existing = this.db.select().from(s.members).where(eq(s.members.id, actor.userId)).get();
    if (
      existing &&
      !existing.removed &&
      existing.name === actor.name &&
      existing.avatarUrl === actor.avatarUrl
    )
      return [];
    return this.tx(() => {
      const row: Member = {
        id: actor.userId,
        name: actor.name,
        avatarUrl: actor.avatarUrl,
        removed: false,
      };
      this.db
        .insert(s.members)
        .values(row)
        .onConflictDoUpdate({
          target: s.members.id,
          set: { name: row.name, avatarUrl: row.avatarUrl, removed: false },
        })
        .run();
      return [this.log("member", "upsert", row)];
    });
  }

  /**
   * Marks a member as gone; joining again undoes it (`ensureMember`). Their issues stay assigned.
   * For the Worker, which checks the caller's role: never reachable by clients.
   */
  removeMember(userId: string): Change[] {
    const existing = this.db.select().from(s.members).where(eq(s.members.id, userId)).get();
    if (!existing || existing.removed) return [];
    return this.tx(() => {
      this.db.update(s.members).set({ removed: true }).where(eq(s.members.id, userId)).run();
      return [this.log("member", "upsert", { ...existing, removed: true })];
    });
  }

  createProject(actor: Actor, raw: unknown): { project: Project; changes: Change[] } {
    requireRole(actor, "admin");
    const input = parse(createProjectInput, raw);
    if (this.db.select().from(s.projects).where(eq(s.projects.key, input.key)).get()) {
      throw new ServiceError("conflict", `Project key ${input.key} is already used`);
    }
    this.requireSpace();
    this.requireUnder(this.count(s.projects), this.limits.projects, "projects", "Delete a project");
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

  updateProject(actor: Actor, raw: unknown): { project: Project; changes: Change[] } {
    requireRole(actor, "admin");
    const { id, ...patch } = parse(updateProjectInput, raw);
    const current = this.db.select().from(s.projects).where(eq(s.projects.id, id)).get();
    if (!current) throw new ServiceError("not_found", `Project ${id} not found`);
    return this.tx(() => {
      const row = { ...current, ...patch };
      this.db
        .update(s.projects)
        .set({ name: row.name, backlogEnabled: row.backlogEnabled })
        .where(eq(s.projects.id, id))
        .run();
      const project = toProject(row);
      const changes = [this.log("project", "upsert", project)];
      if (current.backlogEnabled && !row.backlogEnabled) {
        const inBacklog = and(eq(s.issues.projectId, id), eq(s.issues.status, "backlog"))!;
        const moved = this.issueRows(inBacklog);
        this.db.update(s.issues).set({ status: "todo" }).where(inBacklog).run();
        for (const i of moved)
          changes.push(this.log("issue", "upsert", { ...i, status: "todo" as const }));
      }
      return { project, changes };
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
    const parentId = input.parentId && this.requireParent(input.parentId, null).id;
    this.requireLabels(input.labelIds);
    this.requireSpace();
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
      const id = input.id ?? crypto.randomUUID();
      this.db
        .insert(s.issues)
        .values({
          id,
          projectId: project.id,
          number,
          title: input.title,
          description: input.description,
          status,
          priority: input.priority,
          assigneeId: input.assigneeId,
          parentId,
          dueDate: input.dueDate,
          createdBy: actor.userId,
          createdAt: at,
          updatedAt: at,
        })
        .run();
      this.setLabels(id, input.labelIds);
      const issue = this.getIssue(issueKey(project.key, number));
      return { issue, changes: [this.log("issue", "upsert", issue)] };
    });
  }

  updateIssue(actor: Actor, raw: unknown): { issue: Issue; changes: Change[] } {
    requireRole(actor, "user");
    const { id, labelIds, ...patch } = parse(updateIssueInput, raw);
    const current = this.getIssue(id);
    const project = this.db
      .select()
      .from(s.projects)
      .where(eq(s.projects.id, current.projectId))
      .get()!;
    if (patch.status) checkStatus(project, patch.status);
    if (patch.assigneeId) this.requireMember(patch.assigneeId);
    if (patch.parentId) patch.parentId = this.requireParent(patch.parentId, current).id;
    if (labelIds) this.requireLabels(labelIds);
    // A full workspace can still be triaged: only edits that add text are refused.
    const grows =
      (patch.title?.length ?? current.title.length) +
        (patch.description?.length ?? current.description.length) >
      current.title.length + current.description.length;
    if (grows) this.requireSpace();

    return this.tx(() => {
      if (labelIds) this.setLabels(current.id, labelIds);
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
    this.requireSpace();
    this.requireUnder(
      this.count(s.comments, eq(s.comments.issueId, issue.id)),
      this.limits.commentsPerIssue,
      `comments on ${issue.key}`,
      "Delete old comments",
    );
    return this.tx(() => {
      const comment: Comment = {
        id: input.id ?? crypto.randomUUID(),
        issueId: issue.id,
        authorId: actor.userId,
        authorName: null,
        body: input.body,
        createdAt: this.now(),
      };
      this.db.insert(s.comments).values(comment).run();
      return { comment, changes: [this.log("comment", "upsert", comment)] };
    });
  }

  /** Hard delete. Comments, labels and relations go with it; sub-issues stay, without a parent. */
  deleteIssue(actor: Actor, raw: unknown): { changes: Change[] } {
    requireRole(actor, "user");
    const { id } = parse(idInput, raw);
    const issue = this.getIssue(id);
    return this.tx(() => ({ changes: this.deleteIssueRows(issue.id) }));
  }

  deleteComment(actor: Actor, raw: unknown): { changes: Change[] } {
    requireRole(actor, "user");
    const { id } = parse(idInput, raw);
    const comment = this.db
      .select(commentColumns)
      .from(s.comments)
      .where(eq(s.comments.id, id))
      .get();
    if (!comment) throw new ServiceError("not_found", `Comment ${id} not found`);
    if (comment.authorId !== actor.userId && actor.role !== "admin") {
      throw new ServiceError("forbidden", "Only the author or an admin can delete a comment");
    }
    return this.tx(() => {
      this.db.delete(s.comments).where(eq(s.comments.id, id)).run();
      return { changes: [this.log("comment", "delete", comment)] };
    });
  }

  /** Deletes a project together with every issue in it. */
  deleteProject(actor: Actor, raw: unknown): { changes: Change[] } {
    requireRole(actor, "admin");
    const { id } = parse(idInput, raw);
    const row = this.db.select().from(s.projects).where(eq(s.projects.id, id)).get();
    if (!row) throw new ServiceError("not_found", `Project ${id} not found`);
    return this.tx(() => {
      const ids = this.db
        .select({ id: s.issues.id })
        .from(s.issues)
        .where(eq(s.issues.projectId, id))
        .all();
      const changes = ids.flatMap((i) => this.deleteIssueRows(i.id));
      this.db.delete(s.projects).where(eq(s.projects.id, id)).run();
      changes.push(this.log("project", "delete", toProject(row)));
      return { changes };
    });
  }

  /** Idempotent by name (ignoring case): returns the existing label if there is one. */
  createLabel(actor: Actor, raw: unknown): { label: Label; changes: Change[] } {
    requireRole(actor, "user");
    const input = parse(createLabelInput, raw);
    const existing = this.findLabelByName(input.name);
    if (existing) return { label: existing, changes: [] };
    this.requireSpace();
    this.requireUnder(this.count(s.labels), this.limits.labels, "labels", "Delete unused labels");
    return this.tx(() => {
      const label: Label = {
        id: input.id ?? crypto.randomUUID(),
        name: input.name,
        color: input.color ?? labelColor(input.name),
      };
      this.db.insert(s.labels).values(label).run();
      return { label, changes: [this.log("label", "upsert", label)] };
    });
  }

  updateLabel(actor: Actor, raw: unknown): { label: Label; changes: Change[] } {
    requireRole(actor, "admin");
    const { id, ...patch } = parse(updateLabelInput, raw);
    const current = this.requireLabel(id);
    if (patch.name) {
      const clash = this.findLabelByName(patch.name);
      if (clash && clash.id !== id)
        throw new ServiceError("conflict", `A label named ${clash.name} already exists`);
    }
    return this.tx(() => {
      const label: Label = { ...current, ...patch };
      this.db.update(s.labels).set(label).where(eq(s.labels.id, id)).run();
      return { label, changes: [this.log("label", "upsert", label)] };
    });
  }

  /** Removes the label from every issue, then deletes it. */
  deleteLabel(actor: Actor, raw: unknown): { changes: Change[] } {
    requireRole(actor, "admin");
    const { id } = parse(idInput, raw);
    const label = this.requireLabel(id);
    return this.tx(() => {
      const affected = this.issueRows(
        inArray(
          s.issues.id,
          this.db
            .select({ id: s.issueLabels.issueId })
            .from(s.issueLabels)
            .where(eq(s.issueLabels.labelId, id)),
        ),
      );
      this.db.delete(s.issueLabels).where(eq(s.issueLabels.labelId, id)).run();
      this.db.delete(s.labels).where(eq(s.labels.id, id)).run();
      const changes = affected.map((i) =>
        this.log("issue", "upsert", { ...i, labelIds: i.labelIds.filter((l) => l !== id) }),
      );
      changes.push(this.log("label", "delete", label));
      return { changes };
    });
  }

  addRelation(actor: Actor, raw: unknown): { relation: Relation; changes: Change[] } {
    requireRole(actor, "user");
    const input = parse(relationInput, raw);
    const from = this.getIssue(input.fromId);
    const to = this.getIssue(input.toId);
    if (from.id === to.id) throw new ServiceError("invalid", "An issue cannot relate to itself");
    if (this.relationExists(from.id, to.id, input.type)) {
      throw new ServiceError("conflict", `${from.key} and ${to.key} are already related that way`);
    }
    this.requireSpace();
    for (const issue of [from, to]) this.requireRelationRoom(issue);
    return this.tx(() => {
      this.db
        .insert(s.issueRelations)
        .values({ fromId: from.id, toId: to.id, type: input.type })
        .run();
      const relation = toRelation({ fromId: from.id, toId: to.id, type: input.type });
      return { relation, changes: [this.log("relation", "upsert", relation)] };
    });
  }

  /**
   * Imports a batch of issues from another tracker into one project, in one transaction. Each
   * issue's `ref` (KIL-12) is stored, so importing it again updates it instead of adding a copy.
   * Parents and relations name other issues by ref, from this batch or an earlier one; a ref not
   * imported yet is skipped and reported in `unresolved`, and re-running the batch links it.
   * In a project holding only imported issues, an issue keeps its ref's number (KIL-12 → HOD-12).
   */
  importIssues(
    actor: Actor,
    raw: unknown,
  ): { issues: ImportedIssue[]; unresolved: string[]; changes: Change[] } {
    requireRole(actor, "admin");
    const input = parse(importIssuesInput, raw);
    const key = input.project.toUpperCase();
    const project = this.db.select().from(s.projects).where(eq(s.projects.key, key)).get();
    if (!project) throw new ServiceError("not_found", `Project ${key} not found`);
    const seen = new Set<string>();
    for (const item of input.issues) {
      if (seen.has(item.ref))
        throw new ServiceError("invalid", `${item.ref} appears twice in this batch`);
      seen.add(item.ref);
    }
    this.requireSpace();

    return this.tx(() => {
      const changes: Change[] = [];
      const unresolved: string[] = [];
      const now = this.now();
      const labelIds = new Map<string, string>();
      const labelId = (name: string) => {
        const k = name.toLowerCase();
        let id = labelIds.get(k);
        if (!id) labelIds.set(k, (id = this.findOrCreateLabel(name, changes).id));
        return id;
      };
      // Numbers are only kept while every issue in the project came from an import.
      const keepNumbers =
        this.count(
          s.issues,
          and(eq(s.issues.projectId, project.id), isNull(s.issues.sourceRef)),
        ) === 0;
      let next = project.nextNumber;
      const imported: (ImportedIssue & { id: string })[] = [];

      // Pass 1: every issue exists, so pass 2 can link them to each other.
      for (const item of input.issues) {
        const existing = this.db
          .select({ id: s.issues.id, projectId: s.issues.projectId })
          .from(s.issues)
          .where(eq(s.issues.sourceRef, item.ref))
          .get();
        if (existing && existing.projectId !== project.id) {
          const other = this.issueKeys([existing.id])[existing.id];
          throw new ServiceError("conflict", `${item.ref} was already imported as ${other}`);
        }
        let status = item.status ?? (project.backlogEnabled ? "backlog" : "todo");
        if (status === "backlog" && !project.backlogEnabled) status = "todo";
        const createdAt = item.createdAt ? Date.parse(item.createdAt) : now;
        const fields = {
          title: item.title,
          description: item.description,
          status,
          priority: item.priority,
          dueDate: item.dueDate,
          createdAt,
          updatedAt: item.updatedAt ? Date.parse(item.updatedAt) : createdAt,
        };
        const labels = [...item.labels, IMPORT_LABEL].map(labelId);
        let id: string;
        if (existing) {
          id = existing.id;
          // Without a source date, keep the creation time the first import stored.
          const { createdAt: _created, ...rest } = fields;
          this.db
            .update(s.issues)
            .set(item.createdAt ? fields : rest)
            .where(eq(s.issues.id, id))
            .run();
        } else {
          id = crypto.randomUUID();
          const wanted = Number(/-(\d{1,9})$/.exec(item.ref)?.[1] ?? 0);
          const free =
            keepNumbers &&
            wanted > 0 &&
            !this.db
              .select({ id: s.issues.id })
              .from(s.issues)
              .where(and(eq(s.issues.projectId, project.id), eq(s.issues.number, wanted)))
              .get();
          const number = free ? wanted : next;
          next = Math.max(next, number + 1);
          this.db
            .insert(s.issues)
            .values({
              id,
              projectId: project.id,
              number,
              sourceRef: item.ref,
              assigneeId: null,
              parentId: null,
              createdBy: actor.userId,
              ...fields,
            })
            .run();
        }
        this.setLabels(id, labels);
        imported.push({ id, ref: item.ref, key: "", created: !existing });
      }
      if (next !== project.nextNumber) {
        this.db
          .update(s.projects)
          .set({ nextNumber: next })
          .where(eq(s.projects.id, project.id))
          .run();
      }

      const idByRef = new Map(imported.map((i) => [i.ref, i.id]));
      const resolve = (ref: string) =>
        idByRef.get(ref) ??
        this.db.select({ id: s.issues.id }).from(s.issues).where(eq(s.issues.sourceRef, ref)).get()
          ?.id;

      // Pass 2: parents, relations and comments.
      input.issues.forEach((item, n) => {
        const id = imported[n]!.id;
        if (item.parent === null) {
          this.db.update(s.issues).set({ parentId: null }).where(eq(s.issues.id, id)).run();
        } else if (item.parent !== undefined) {
          const parentId = resolve(item.parent);
          if (!parentId) unresolved.push(`${item.ref}: parent ${item.parent} is not imported yet`);
          else {
            const parent = this.requireParent(parentId, this.getIssue(id));
            this.db.update(s.issues).set({ parentId: parent.id }).where(eq(s.issues.id, id)).run();
          }
        }

        for (const r of item.relations) {
          const otherId = resolve(r.ref);
          if (!otherId) {
            unresolved.push(`${item.ref}: ${r.type} ${r.ref} is not imported yet`);
            continue;
          }
          if (otherId === id) continue;
          const type: RelationType =
            r.type === "duplicate_of" ? "duplicate" : r.type === "blocked_by" ? "blocks" : r.type;
          const [fromId, toId] = r.type === "blocked_by" ? [otherId, id] : [id, otherId];
          if (this.relationExists(fromId, toId, type)) continue;
          for (const issueId of [fromId, toId]) this.requireRelationRoom(this.getIssue(issueId));
          this.db.insert(s.issueRelations).values({ fromId, toId, type }).run();
          changes.push(this.log("relation", "upsert", toRelation({ fromId, toId, type })));
        }

        for (const c of item.comments) {
          const createdAt = Date.parse(c.createdAt);
          const dup = this.db
            .select({ id: s.comments.id })
            .from(s.comments)
            .where(
              and(
                eq(s.comments.issueId, id),
                eq(s.comments.createdAt, createdAt),
                eq(s.comments.body, c.body),
              ),
            )
            .get();
          if (dup) continue;
          this.requireUnder(
            this.count(s.comments, eq(s.comments.issueId, id)),
            this.limits.commentsPerIssue,
            `comments on ${item.ref}`,
            "Import fewer comments",
          );
          const comment: Comment = {
            id: crypto.randomUUID(),
            issueId: id,
            authorId: actor.userId,
            authorName: c.author,
            body: c.body,
            createdAt,
          };
          this.db.insert(s.comments).values(comment).run();
          changes.push(this.log("comment", "upsert", comment));
        }
      });

      // Logged last, so each row carries its parent and labels.
      const issues = imported.map(({ id, ref, created }) => {
        const issue = this.getIssue(id);
        changes.push(this.log("issue", "upsert", issue));
        return { ref, key: issue.key, created };
      });
      return { issues, unresolved, changes };
    });
  }

  removeRelation(actor: Actor, raw: unknown): { changes: Change[] } {
    requireRole(actor, "user");
    const input = parse(relationInput, raw);
    const where = and(
      eq(s.issueRelations.fromId, input.fromId),
      eq(s.issueRelations.toId, input.toId),
      eq(s.issueRelations.type, input.type),
    );
    const row = this.db.select().from(s.issueRelations).where(where).get();
    if (!row) throw new ServiceError("not_found", "That relation does not exist");
    return this.tx(() => {
      this.db.delete(s.issueRelations).where(where).run();
      return { changes: [this.log("relation", "delete", toRelation(row))] };
    });
  }

  // ---------- internals ----------

  /** Deletes an issue and everything hanging off it. Call inside a transaction. */
  private deleteIssueRows(id: string): Change[] {
    const issue = this.getIssue(id);
    const changes: Change[] = [];
    const comments = this.commentsFor(id);
    const relations = this.relationsFor(id);
    const children = this.subIssues(id);
    this.db.delete(s.comments).where(eq(s.comments.issueId, id)).run();
    this.db.delete(s.issueLabels).where(eq(s.issueLabels.issueId, id)).run();
    this.db
      .delete(s.issueRelations)
      .where(or(eq(s.issueRelations.fromId, id), eq(s.issueRelations.toId, id)))
      .run();
    const at = this.now();
    if (children.length > 0) {
      this.db
        .update(s.issues)
        .set({ parentId: null, updatedAt: at })
        .where(eq(s.issues.parentId, id))
        .run();
    }
    this.db.delete(s.issues).where(eq(s.issues.id, id)).run();
    for (const c of comments) changes.push(this.log("comment", "delete", c));
    for (const r of relations) changes.push(this.log("relation", "delete", r));
    for (const child of children)
      changes.push(this.log("issue", "upsert", { ...child, parentId: null, updatedAt: at }));
    changes.push(this.log("issue", "delete", issue));
    return changes;
  }

  private relationExists(fromId: string, toId: string, type: RelationType): boolean {
    const exists = (a: string, b: string) =>
      this.db
        .select()
        .from(s.issueRelations)
        .where(
          and(
            eq(s.issueRelations.fromId, a),
            eq(s.issueRelations.toId, b),
            eq(s.issueRelations.type, type),
          ),
        )
        .get() !== undefined;
    const symmetric = type === "related" || type === "duplicate";
    return exists(fromId, toId) || (symmetric && exists(toId, fromId));
  }

  private requireRelationRoom(issue: Issue) {
    this.requireUnder(
      this.count(
        s.issueRelations,
        or(eq(s.issueRelations.fromId, issue.id), eq(s.issueRelations.toId, issue.id)),
      ),
      this.limits.relationsPerIssue,
      `relations on ${issue.key}`,
      "Remove a relation",
    );
  }

  /** The label named `name` (ignoring case), created if missing. Call inside a transaction. */
  private findOrCreateLabel(name: string, changes: Change[]): Label {
    const existing = this.findLabelByName(name);
    if (existing) return existing;
    this.requireUnder(this.count(s.labels), this.limits.labels, "labels", "Delete unused labels");
    const label: Label = { id: crypto.randomUUID(), name: name.trim(), color: labelColor(name) };
    this.db.insert(s.labels).values(label).run();
    changes.push(this.log("label", "upsert", label));
    return label;
  }

  private setLabels(issueId: string, labelIds: string[]) {
    this.db.delete(s.issueLabels).where(eq(s.issueLabels.issueId, issueId)).run();
    const unique = [...new Set(labelIds)];
    if (unique.length > 0) {
      this.db
        .insert(s.issueLabels)
        .values(unique.map((labelId) => ({ issueId, labelId })))
        .run();
    }
  }

  private requireLabels(labelIds: string[]) {
    if (labelIds.length === 0) return;
    const found = new Set(
      this.db
        .select({ id: s.labels.id })
        .from(s.labels)
        .where(inArray(s.labels.id, labelIds))
        .all()
        .map((r) => r.id),
    );
    const missing = labelIds.find((id) => !found.has(id));
    if (missing) throw new ServiceError("invalid", `Label ${missing} not found`);
  }

  private requireLabel(id: string): Label {
    const label = this.db.select().from(s.labels).where(eq(s.labels.id, id)).get();
    if (!label) throw new ServiceError("not_found", `Label ${id} not found`);
    return label;
  }

  private findLabelByName(name: string): Label | undefined {
    return this.db
      .select()
      .from(s.labels)
      .where(sql`lower(${s.labels.name}) = lower(${name.trim()})`)
      .get();
  }

  private tx<T extends { changes: Change[] } | Change[]>(fn: () => T): T {
    let result: T;
    try {
      result = this.db.transaction(() => fn());
    } catch (e) {
      // Rolled back: whatever log() counted was never written.
      this.logBytes = undefined;
      throw e;
    }
    this.trimLog();
    return result;
  }

  private log<E extends Entity>(entity: E, op: "upsert" | "delete", row: EntityRow[E]): Change {
    const inserted = this.db
      .insert(s.changeLog)
      .values({ entity, entityId: row.id, op, row, at: this.now() })
      .returning({ version: s.changeLog.version, size: logRowBytes })
      .get();
    if (this.logBytes !== undefined) this.logBytes += inserted.size;
    return { version: inserted.version, entity, op, row } as Change;
  }

  /**
   * Keeps the log within `CHANGE_LOG_KEEP` entries and `changeLogBytes`. Clients behind the oldest
   * entry reload a snapshot. The newest entry always stays: it is the workspace's version.
   */
  private trimLog() {
    const newest = this.version();
    const oldest =
      this.db
        .select({ v: sql<number>`min(${s.changeLog.version})` })
        .from(s.changeLog)
        .get()?.v ?? newest;
    this.logBytes ??=
      this.db
        .select({ n: sql<number>`coalesce(sum(${logRowBytes}), 0)` })
        .from(s.changeLog)
        .get()?.n ?? 0;
    const byCount = newest - CHANGE_LOG_KEEP;
    const overBytes = this.logBytes > this.limits.changeLogBytes;
    if (!overBytes && oldest > byCount) return;
    // Over the size: trim to three quarters, so the next few writes don't each trim again.
    const target = overBytes ? Math.floor(this.limits.changeLogBytes * 0.75) : Infinity;
    const entries = this.db
      .select({ version: s.changeLog.version, size: logRowBytes })
      .from(s.changeLog)
      .where(sql`${s.changeLog.version} < ${newest}`)
      .orderBy(asc(s.changeLog.version))
      .limit(overBytes ? CHANGE_LOG_KEEP : byCount - oldest + 1)
      .all();
    let upTo = 0;
    for (const entry of entries) {
      if (entry.version > byCount && this.logBytes <= target) break;
      upTo = entry.version;
      this.logBytes -= entry.size;
    }
    if (upTo > 0) this.db.delete(s.changeLog).where(lte(s.changeLog.version, upTo)).run();
  }

  private findIssue(idOrKey: string): Issue | undefined {
    // Ids are UUIDs and keys are short; anything longer can't match, so don't scan it.
    if (idOrKey.length > 64) return undefined;
    const m = /^([A-Z][A-Z0-9]{1,9})-(\d+)$/.exec(idOrKey.trim().toUpperCase());
    const where = m
      ? and(eq(s.projects.key, m[1]!), eq(s.issues.number, Number(m[2])))
      : eq(s.issues.id, idOrKey);
    return this.issueRows(where)[0];
  }

  private issueRows(where?: ReturnType<typeof eq>): Issue[] {
    const q = this.db
      .select({ issue: issueColumns, projectKey: s.projects.key })
      .from(s.issues)
      .innerJoin(s.projects, eq(s.projects.id, s.issues.projectId));
    const rows = (where ? q.where(where) : q)
      .orderBy(asc(s.projects.key), asc(s.issues.number))
      .all();
    // One extra query for labels, grouped by issue, filtered by the same condition.
    const labelsByIssue = new Map<string, string[]>();
    if (rows.length > 0) {
      const lq = this.db
        .select({ issueId: s.issueLabels.issueId, labelId: s.issueLabels.labelId })
        .from(s.issueLabels)
        .innerJoin(s.labels, eq(s.labels.id, s.issueLabels.labelId))
        .innerJoin(s.issues, eq(s.issues.id, s.issueLabels.issueId))
        .innerJoin(s.projects, eq(s.projects.id, s.issues.projectId));
      for (const l of (where ? lq.where(where) : lq)
        .orderBy(asc(sql`lower(${s.labels.name})`))
        .all()) {
        const list = labelsByIssue.get(l.issueId);
        if (list) list.push(l.labelId);
        else labelsByIssue.set(l.issueId, [l.labelId]);
      }
    }
    return rows.map(({ issue, projectKey }) => ({
      ...issue,
      key: issueKey(projectKey, issue.number),
      status: issue.status as Status,
      priority: issue.priority as Priority,
      labelIds: labelsByIssue.get(issue.id) ?? [],
    }));
  }

  private requireMember(userId: string) {
    const member = this.db.select().from(s.members).where(eq(s.members.id, userId)).get();
    if (!member || member.removed) {
      throw new ServiceError("invalid", `User ${userId} is not a member of this workspace`);
    }
  }

  /**
   * The parent `child` (null for a new issue) may go under: it exists, the move makes no cycle,
   * the parent has room, and the deepest issue below `child` stays within `subIssueDepth`.
   */
  private requireParent(parentId: string, child: Issue | null): Issue {
    const parent = this.findIssue(parentId);
    if (!parent) throw new ServiceError("invalid", `Parent issue ${parentId} not found`);
    if (parent.id === child?.parentId) return parent;
    // Stored chains respect the depth cap, so this walk always reaches the top.
    let level = 0;
    for (let cursor: Issue | undefined = parent; cursor; level++) {
      if (cursor.id === child?.id)
        throw new ServiceError("invalid", "An issue cannot be its own ancestor");
      if (level > this.limits.subIssueDepth) break;
      cursor = cursor.parentId ? this.findIssue(cursor.parentId) : undefined;
    }
    if (level + (child ? this.height(child.id) : 1) > this.limits.subIssueDepth) {
      throw new ServiceError(
        "limit_reached",
        `Sub-issues can nest at most ${this.limits.subIssueDepth} levels deep. ${LIMIT_HELP}`,
      );
    }
    this.requireUnder(
      this.count(s.issues, eq(s.issues.parentId, parent.id)),
      this.limits.subIssuesPerParent,
      `sub-issues under ${parent.key}`,
      "Move some to another parent",
    );
    return parent;
  }

  /** Levels from `id` down to its deepest sub-issue: 1 for an issue with none. */
  private height(id: string): number {
    // One recursive query, not an IN list per level: a level can hold more issues than SQLite
    // allows bound parameters. Stops one past the cap, which is all the caller needs to know.
    const row = this.db.get<{ h: number | null }>(
      sql`WITH RECURSIVE sub(id, depth) AS (
            SELECT ${id}, 1
            UNION ALL
            SELECT issues.id, sub.depth + 1 FROM issues JOIN sub ON issues.parent_id = sub.id
            WHERE sub.depth <= ${this.limits.subIssueDepth}
          ) SELECT max(depth) AS h FROM sub`,
    );
    return row?.h ?? 1;
  }

  private count(table: SQLiteTable, where?: SQL): number {
    return this.db.select({ n: count() }).from(table).where(where).get()?.n ?? 0;
  }

  /**
   * Refuses a write that would add a row past `max`. The message is final, not "try again": it
   * reaches people as a toast and agents as an MCP error, so it says what frees room.
   */
  private requireUnder(used: number, max: number, what: string, fix: string) {
    if (used < max) return;
    throw new ServiceError(
      "limit_reached",
      `This workspace has reached its limit of ${max.toLocaleString("en-US")} ${what}. ${fix} to make room. ${LIMIT_HELP}`,
    );
  }

  /** Refuses writes that add data once the workspace's database is at its size limit. */
  private requireSpace() {
    if (this.storageBytes() < this.limits.storageBytes) return;
    const mb = Math.round(this.limits.storageBytes / (1024 * 1024));
    throw new ServiceError(
      "limit_reached",
      `This workspace is full (${mb} MB). Delete issues or comments to make room. ${LIMIT_HELP}`,
    );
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

function toRelation(row: typeof s.issueRelations.$inferSelect): Relation {
  const type = row.type as RelationType;
  return { id: relationId(row.fromId, type, row.toId), fromId: row.fromId, toId: row.toId, type };
}

/** Turn free text into a safe FTS5 prefix query: each word quoted, last word prefix-matched. */
function toFtsQuery(input: string): string {
  // Bounded: a socket frame can carry megabytes, and each word becomes a MATCH term.
  const words = (input.slice(0, MAX_QUERY_LENGTH).match(/[\p{L}\p{N}_]+/gu) ?? []).slice(
    0,
    MAX_QUERY_WORDS,
  );
  // The last word is still being typed, so it matches as a prefix. A 1-letter prefix would walk
  // most of the index: after other words it waits for a second letter; alone it matches whole.
  const last = words.at(-1);
  if (last && last.length < MIN_PREFIX && words.length > 1) words.pop();
  return words
    .map((w, i) => `"${w}"${i === words.length - 1 && w.length >= MIN_PREFIX ? "*" : ""}`)
    .join(" ");
}
