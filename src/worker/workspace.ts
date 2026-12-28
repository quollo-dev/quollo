import { Agent, type Connection, type ConnectionContext, callable, getCurrentAgent } from "agents";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import {
  type Actor,
  type Change,
  type ChangeMessage,
  CLOSE_REAUTHENTICATE,
  CLOSE_REVOKED,
  CLOSE_TOO_MANY_CONNECTIONS,
  CLOSE_UNAUTHENTICATED,
  type CommentsReply,
  CONNECTION_EXPIRED,
  MAX_CONNECTION_AGE_MS,
  type Snapshot,
} from "../shared/model";
import migrations from "./db/migrations/migrations.js";
import * as schema from "./db/schema";
import { ACTOR_HEADER, decodeActor } from "./actor";
import { DEMO_DELETE_GRACE_MS, seedDemo } from "./demo";
import { resolveActor } from "./directory";
import { TokenBucket } from "./limits";
import { type IssueFilter, ServiceError, WorkspaceService } from "./service/workspace-service";

type ConnState = { actor: Actor; connectedAt: number };

/** Per user, per workspace: a burst of 60 calls, then 10 a second (search typing is ≤7/s). */
const CALL_BURST = 60;
const CALLS_PER_SECOND = 10;
/** Sockets one user may hold open to one workspace (tabs, devices). */
const MAX_CONNECTIONS_PER_USER = 10;

export function isExpired(state: ConnState | null | undefined, now = Date.now()): boolean {
  // A state without connectedAt (written before it existed) has no known age: treat it as expired.
  if (!state || typeof state.connectedAt !== "number") return true;
  return now - state.connectedAt > MAX_CONNECTION_AGE_MS;
}

/** Operations agents (MCP) and the Worker can run over Durable Object RPC on behalf of an actor. */
export type WorkspaceOp =
  | { op: "listProjects" }
  | { op: "listMembers" }
  | { op: "listIssues" }
  | { op: "search"; query: string; limit?: number }
  | { op: "getIssue"; idOrKey: string; commentLimit?: number }
  | { op: "findIssues"; filter: IssueFilter }
  | { op: "listComments"; idOrKey: string; limit: number; offset?: number }
  | { op: "issueKeys"; ids: string[] }
  | { op: "createIssue"; input: unknown }
  | { op: "updateIssue"; input: unknown }
  | { op: "addComment"; input: unknown }
  | { op: "createProject"; input: unknown }
  | { op: "deleteIssue"; input: unknown }
  | { op: "listLabels" }
  | { op: "createLabel"; input: unknown }
  | { op: "addRelation"; input: unknown }
  | { op: "removeRelation"; input: unknown }
  | { op: "importIssues"; input: unknown };

/**
 * One instance per workspace: owns its SQLite database and every live connection.
 * All writes flow through here, so ordering is total and broadcasts are trivially consistent.
 */
export class WorkspaceAgent extends Agent<Env> {
  #svc: WorkspaceService | undefined;
  /** In memory: lost on hibernation, which only follows idleness, when every bucket is full. */
  #buckets = new Map<string, TokenBucket>();

  get #service(): WorkspaceService {
    if (!this.#svc) throw new Error("workspace not started");
    return this.#svc;
  }

  async onStart() {
    const db = drizzle(this.ctx.storage, { schema });
    await migrate(db, migrations);
    const sql = this.ctx.storage.sql;
    this.#svc = new WorkspaceService(db, { storageBytes: () => sql.databaseSize });
  }

  /**
   * The agent's shared state isn't used, and clients may not write it: the SDK would otherwise
   * store and broadcast any member's `cf_agent_state` frame, whatever their role.
   */
  validateStateChange(_next: unknown, source: Connection | "server"): void {
    if (source !== "server") throw new Error("Agent state is read-only for clients");
  }

  /** No sub-agents: refuse every `/sub/` hop (the Worker refuses those paths too). */
  override async onBeforeSubAgent() {
    return new Response("Not found", { status: 404 });
  }

  /** The Worker authenticated the user and forwarded who they are; keep it on the connection. */
  onConnect(connection: Connection, ctx: ConnectionContext) {
    const actor = decodeActor(ctx.request.headers.get(ACTOR_HEADER));
    if (!actor) {
      connection.close(CLOSE_UNAUTHENTICATED, "unauthenticated");
      return;
    }
    let open = 0;
    for (const conn of this.getConnections<ConnState>())
      if (conn.state?.actor.userId === actor.userId) open++;
    if (open >= MAX_CONNECTIONS_PER_USER) {
      connection.close(CLOSE_TOO_MANY_CONNECTIONS, "too many connections");
      return;
    }
    connection.setState({ actor, connectedAt: Date.now() } satisfies ConnState);
    if (!this.#service.isRemoved(actor.userId)) {
      this.publish(this.#service.ensureMember(actor));
      return;
    }
    void this.#readmit(actor).then(
      (member) => member || connection.close(CLOSE_REVOKED, "membership revoked"),
      (e: unknown) => {
        console.error("workspace: checking a returning member failed", e);
        connection.close(CLOSE_REAUTHENTICATE, "reauthenticate");
      },
    );
  }

  /**
   * For someone marked as gone: they joined again, or this request was let in just before they were
   * removed. The directory says which; only the first makes them a member here again.
   */
  async #readmit(actor: Actor): Promise<boolean> {
    if (!(await resolveActor(this.env.DIRECTORY, actor.userId, this.name))) return false;
    this.publish(this.#service.ensureMember(actor));
    return true;
  }

  // ---------- WebSocket RPC (browser) ----------

  @callable()
  snapshot(): Snapshot {
    this.connActor();
    return this.#service.snapshot();
  }

  /** One issue's comments; the snapshot leaves them out. */
  @callable()
  comments(issueId: string): CommentsReply {
    this.connActor();
    const svc = this.#service;
    return { version: svc.version(), comments: svc.commentsFor(issueId) };
  }

  /** `null` means the change log no longer covers `since`: reload the snapshot. */
  @callable()
  changesSince(since: number): Change[] | null {
    this.connActor();
    return this.#service.changesSince(since);
  }

  @callable()
  search(query: string) {
    this.connActor();
    return this.#service.search(query);
  }

  @callable()
  createProject(input: unknown) {
    const { project, changes } = this.#service.createProject(this.connActor(), input);
    return { project, version: this.publish(changes) };
  }

  @callable()
  updateProject(input: unknown) {
    const { project, changes } = this.#service.updateProject(this.connActor(), input);
    return { project, version: this.publish(changes) };
  }

  @callable()
  createIssue(input: unknown) {
    const { issue, changes } = this.#service.createIssue(this.connActor(), input);
    return { issue, version: this.publish(changes) };
  }

  @callable()
  updateIssue(input: unknown) {
    const { issue, changes } = this.#service.updateIssue(this.connActor(), input);
    return { issue, version: this.publish(changes) };
  }

  @callable()
  addComment(input: unknown) {
    const { comment, changes } = this.#service.addComment(this.connActor(), input);
    return { comment, version: this.publish(changes) };
  }

  @callable()
  deleteIssue(input: unknown) {
    return { version: this.publish(this.#service.deleteIssue(this.connActor(), input).changes) };
  }

  @callable()
  deleteComment(input: unknown) {
    return { version: this.publish(this.#service.deleteComment(this.connActor(), input).changes) };
  }

  @callable()
  deleteProject(input: unknown) {
    return { version: this.publish(this.#service.deleteProject(this.connActor(), input).changes) };
  }

  @callable()
  createLabel(input: unknown) {
    const { label, changes } = this.#service.createLabel(this.connActor(), input);
    return { label, version: this.publish(changes) };
  }

  @callable()
  updateLabel(input: unknown) {
    const { label, changes } = this.#service.updateLabel(this.connActor(), input);
    return { label, version: this.publish(changes) };
  }

  @callable()
  deleteLabel(input: unknown) {
    return { version: this.publish(this.#service.deleteLabel(this.connActor(), input).changes) };
  }

  @callable()
  addRelation(input: unknown) {
    const { relation, changes } = this.#service.addRelation(this.connActor(), input);
    return { relation, version: this.publish(changes) };
  }

  @callable()
  removeRelation(input: unknown) {
    return {
      version: this.publish(this.#service.removeRelation(this.connActor(), input).changes),
    };
  }

  // ---------- Durable Object RPC (Worker / MCP), not reachable over WebSocket ----------

  /**
   * Close every socket `userId` has open so they reconnect with their current role. Call this
   * after changing their membership in D1 (`removed`: they are no longer a member).
   * Returns how many sockets were closed.
   */
  reauthorize(userId: string, removed = false): number {
    let closed = 0;
    for (const conn of this.getConnections<ConnState>()) {
      if (conn.state?.actor.userId !== userId) continue;
      if (removed) conn.close(CLOSE_REVOKED, "membership revoked");
      else conn.close(CLOSE_REAUTHENTICATE, "reauthenticate");
      closed++;
    }
    return closed;
  }

  /** After `userId`'s membership is deleted in D1: ends their sockets and marks them as gone. */
  removeMember(userId: string): void {
    this.reauthorize(userId, true);
    this.publish(this.#service.removeMember(userId));
  }

  /**
   * After the workspace is deleted in D1: ends every socket and wipes all storage. The wipe is
   * scheduled, not run here, because it aborts this object (and so the call); alarms also retry.
   */
  async deleteWorkspace(): Promise<void> {
    await this.schedule(new Date(), "wipe");
    for (const conn of this.getConnections()) conn.close(CLOSE_REVOKED, "workspace deleted");
  }

  /** Runs from the schedule above. */
  async wipe(): Promise<void> {
    await this.destroy();
  }

  /**
   * Runs `req` as `actor`. Expected failures (`ServiceError`: forbidden, not found, invalid…) come
   * back as `{ error }`, since error classes don't survive RPC; anything else is a real fault.
   */
  async run(actor: Actor, req: WorkspaceOp): Promise<unknown> {
    try {
      return await this.#run(actor, req);
    } catch (e) {
      if (e instanceof ServiceError) return { error: { code: e.code, message: e.message } };
      throw e;
    }
  }

  async #run(actor: Actor, req: WorkspaceOp): Promise<unknown> {
    const svc = this.#service;
    if (!svc.isRemoved(actor.userId)) this.publish(svc.ensureMember(actor));
    else if (!(await this.#readmit(actor)))
      throw new ServiceError("forbidden", "You are no longer a member of this workspace");
    switch (req.op) {
      case "listProjects":
        return svc.listProjects();
      case "listMembers":
        return svc.listMembers();
      case "listIssues":
        return svc.listIssues();
      case "search":
        return svc.search(req.query, req.limit);
      case "getIssue": {
        const issue = svc.getIssue(req.idOrKey);
        const labelById = new Map(svc.listLabels().map((l) => [l.id, l]));
        // The newest comments only (newest first): a long thread would swamp an agent's context.
        const page = svc.commentsPage(issue.id, { limit: req.commentLimit ?? 20 });
        const relations = svc.relationsFor(issue.id).map((r) => {
          const outgoing = r.fromId === issue.id;
          const other = svc.getIssue(outgoing ? r.toId : r.fromId);
          // Phrase it from this issue's point of view.
          const type =
            r.type === "blocks"
              ? outgoing
                ? "blocks"
                : "blocked_by"
              : r.type === "duplicate"
                ? outgoing
                  ? "duplicate_of"
                  : "duplicated_by"
                : "related";
          return { type, issue: { key: other.key, title: other.title, status: other.status } };
        });
        return {
          issue,
          labels: issue.labelIds.flatMap((id) => labelById.get(id) ?? []),
          relations,
          subIssues: svc.subIssues(issue.id),
          comments: page.comments,
          commentCount: page.total,
        };
      }
      case "findIssues":
        return svc.findIssues(req.filter);
      case "listComments":
        return svc.commentsPage(svc.getIssue(req.idOrKey).id, {
          limit: req.limit,
          offset: req.offset,
        });
      case "issueKeys":
        return svc.issueKeys(req.ids);
      case "createIssue":
        return this.publishResult(svc.createIssue(actor, req.input));
      case "updateIssue":
        return this.publishResult(svc.updateIssue(actor, req.input));
      case "addComment":
        return this.publishResult(svc.addComment(actor, req.input));
      case "createProject":
        return this.publishResult(svc.createProject(actor, req.input));
      case "deleteIssue":
        return this.publishResult(svc.deleteIssue(actor, req.input));
      case "listLabels":
        return svc.listLabels();
      case "createLabel":
        return this.publishResult(svc.createLabel(actor, req.input));
      case "addRelation":
        return this.publishResult(svc.addRelation(actor, req.input));
      case "removeRelation":
        return this.publishResult(svc.removeRelation(actor, req.input));
      case "importIssues":
        return this.publishResult(svc.importIssues(actor, req.input));
    }
  }

  /**
   * Makes this new workspace a visitor's demo: fills it with sample issues, and deletes it soon
   * after `expiresAt`, when their cookie stops working. The deletion is scheduled first, so a failed fill can't leave a demo behind.
   */
  async startDemo(expiresAt: number): Promise<void> {
    await this.schedule(new Date(expiresAt + DEMO_DELETE_GRACE_MS), "expireDemo");
    seedDemo(drizzle(this.ctx.storage, { schema }));
  }

  /** Runs from the schedule above. Closes every socket and deletes all storage. */
  async expireDemo(): Promise<void> {
    await this.destroy();
  }

  // ---------- internals ----------

  private connActor(): Actor {
    const { connection } = getCurrentAgent();
    const conn = connection as Connection<ConnState> | undefined;
    const state = conn?.state;
    if (!state?.actor) throw new Error("unauthenticated");
    if (isExpired(state)) {
      // Close after this call's error reply is sent, so the client sees CONNECTION_EXPIRED
      // (nothing was done, safe to retry) and not an ambiguous "Connection closed".
      setTimeout(() => conn!.close(CLOSE_REAUTHENTICATE, "reauthenticate"), 0);
      throw new Error(CONNECTION_EXPIRED);
    }
    this.#spend(state.actor.userId);
    return state.actor;
  }

  /**
   * Every socket call spends from the caller's budget in this workspace. Not `run()`: one MCP tool
   * call makes several of those, and the Worker already limits /mcp per user.
   */
  #spend(userId: string) {
    let bucket = this.#buckets.get(userId);
    if (!bucket)
      this.#buckets.set(userId, (bucket = new TokenBucket(CALL_BURST, CALLS_PER_SECOND)));
    if (!bucket.take())
      throw new ServiceError("rate_limited", "Too many requests. Slow down and try again.");
  }

  private publishResult<T extends { changes: Change[] }>({ changes, ...rest }: T) {
    this.publish(changes);
    return rest;
  }

  /** Broadcast changes to every connection; returns the newest version (or 0 if none). */
  private publish(changes: Change[]): number {
    if (changes.length === 0) return 0;
    // Sockets past their max age get no new data: close them so they reconnect and re-authorize.
    const expired: string[] = [];
    for (const conn of this.getConnections<ConnState>()) {
      // No state yet: the socket is still inside onConnect (or was just refused there), not old.
      if (!conn.state || !isExpired(conn.state)) continue;
      conn.close(CLOSE_REAUTHENTICATE, "reauthenticate");
      expired.push(conn.id);
    }
    this.broadcast(
      JSON.stringify({ type: "quollo:changes", changes } satisfies ChangeMessage),
      expired,
    );
    return changes[changes.length - 1]!.version;
  }
}
