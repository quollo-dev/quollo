import { type SQL, and, asc, desc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import {
  type Actor,
  type Change,
  type Comment,
  type Entity,
  type EntityRow,
  type Issue,
  type Label,
  type Member,
  type Priority,
  type Project,
  type Relation,
  type RelationType,
  type Snapshot,
  type Status,
  addCommentInput,
  createIssueInput,
  createLabelInput,
  createProjectInput,
  idInput,
  issueKey,
  labelColor,
  relationId,
  relationInput,
  updateIssueInput,
  updateLabelInput,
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

/** How many change-log rows to keep for reconnect catch-up. Older clients reload a snapshot. */
export const CHANGE_LOG_KEEP = 5_000;

/** Search input past these is ignored. */
export const MAX_QUERY_LENGTH = 200;
const MAX_QUERY_WORDS = 16;

export class ServiceError extends Error {
  constructor(
    readonly code: "forbidden" | "not_found" | "invalid" | "conflict" | "rate_limited",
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
      .select()
      .from(s.comments)
      .where(eq(s.comments.issueId, issueId))
      .orderBy(asc(s.comments.createdAt))
      .all();
  }

  listLabels(): Label[] {
    return this.db.select().from(s.labels).orderBy(asc(s.labels.name)).all();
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
        sql`SELECT issues.id AS id FROM issues_fts JOIN issues ON issues.rowid = issues_fts.rowid
            WHERE issues_fts MATCH ${match} ORDER BY bm25(issues_fts) LIMIT ${limit}`,
      )
      .map((r) => r.id);
    if (ids.length === 0) return [];
    const byId = new Map(this.issueRows(inArray(s.issues.id, ids)).map((i) => [i.id, i]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  /**
   * Issues matching an optional full-text `query` and filters, best match first (newest-updated
   * first without a query). Filters run in SQL, so `total` counts every match, not just this page.
   * `assigneeId: null` means unassigned.
   */
  findIssues(filter: IssueFilter): { issues: Issue[]; total: number } {
    const where: SQL[] = [];
    let from = sql`issues`;
    let order = sql`issues.updated_at DESC, issues.id`;
    if (filter.query !== undefined) {
      const match = toFtsQuery(filter.query);
      if (!match) return { issues: [], total: 0 };
      from = sql`issues_fts JOIN issues ON issues.rowid = issues_fts.rowid`;
      where.push(sql`issues_fts MATCH ${match}`);
      order = sql`bm25(issues_fts), issues.id`;
    }
    if (filter.status) where.push(sql`issues.status = ${filter.status}`);
    if (filter.assigneeId === null) where.push(sql`issues.assignee_id IS NULL`);
    else if (filter.assigneeId !== undefined)
      where.push(sql`issues.assignee_id = ${filter.assigneeId}`);
    if (filter.projectId) where.push(sql`issues.project_id = ${filter.projectId}`);
    const cond = where.length > 0 ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``;

    const total =
      this.db.get<{ total: number }>(sql`SELECT count(*) AS total FROM ${from} ${cond}`)?.total ??
      0;
    const ids = this.db
      .all<{ id: string }>(
        sql`SELECT issues.id AS id FROM ${from} ${cond} ORDER BY ${order}
            LIMIT ${filter.limit} OFFSET ${filter.offset ?? 0}`,
      )
      .map((r) => r.id);
    if (ids.length === 0) return { issues: [], total };
    const byId = new Map(this.issueRows(inArray(s.issues.id, ids)).map((i) => [i.id, i]));
    return { issues: ids.flatMap((id) => byId.get(id) ?? []), total };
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
      .select()
      .from(s.comments)
      .where(eq(s.comments.issueId, issueId))
      // rowid breaks same-millisecond ties in insertion order.
      .orderBy(desc(s.comments.createdAt), desc(sql`rowid`))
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
    this.requireLabels(input.labelIds);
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
          parentId: input.parentId,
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
    if (patch.parentId) this.requireParent(patch.parentId, current.id);
    if (labelIds) this.requireLabels(labelIds);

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
    const comment = this.db.select().from(s.comments).where(eq(s.comments.id, id)).get();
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
    const exists = (a: string, b: string) =>
      this.db
        .select()
        .from(s.issueRelations)
        .where(
          and(
            eq(s.issueRelations.fromId, a),
            eq(s.issueRelations.toId, b),
            eq(s.issueRelations.type, input.type),
          ),
        )
        .get();
    const symmetric = input.type === "related" || input.type === "duplicate";
    if (exists(from.id, to.id) || (symmetric && exists(to.id, from.id))) {
      throw new ServiceError("conflict", `${from.key} and ${to.key} are already related that way`);
    }
    return this.tx(() => {
      this.db
        .insert(s.issueRelations)
        .values({ fromId: from.id, toId: to.id, type: input.type })
        .run();
      const relation = toRelation({ fromId: from.id, toId: to.id, type: input.type });
      return { relation, changes: [this.log("relation", "upsert", relation)] };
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
      for (const l of (where ? lq.where(where) : lq).orderBy(asc(s.labels.name)).all()) {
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
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ");
}
