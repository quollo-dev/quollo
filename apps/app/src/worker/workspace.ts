import { Agent, type Connection, type ConnectionContext, callable, getCurrentAgent } from "agents";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import type { Actor, Change, ChangeMessage, CommentsReply, Snapshot } from "../shared/model";
import migrations from "./db/migrations/migrations.js";
import * as schema from "./db/schema";
import { ACTOR_HEADER, decodeActor } from "./actor";
import { WorkspaceService } from "./service/workspace-service";

type ConnState = { actor: Actor };

/** Operations agents (MCP) and the Worker can run over Durable Object RPC on behalf of an actor. */
export type WorkspaceOp =
  | { op: "listProjects" }
  | { op: "listMembers" }
  | { op: "listIssues" }
  | { op: "search"; query: string; limit?: number }
  | { op: "getIssue"; idOrKey: string }
  | { op: "createIssue"; input: unknown }
  | { op: "updateIssue"; input: unknown }
  | { op: "addComment"; input: unknown }
  | { op: "createProject"; input: unknown }
  | { op: "deleteIssue"; input: unknown }
  | { op: "listLabels" }
  | { op: "createLabel"; input: unknown }
  | { op: "addRelation"; input: unknown }
  | { op: "removeRelation"; input: unknown };

/**
 * One instance per workspace: owns its SQLite database and every live connection.
 * All writes flow through here, so ordering is total and broadcasts are trivially consistent.
 */
export class WorkspaceDO extends Agent<Env> {
  #svc: WorkspaceService | undefined;

  get #service(): WorkspaceService {
    if (!this.#svc) throw new Error("workspace not started");
    return this.#svc;
  }

  async onStart() {
    const db = drizzle(this.ctx.storage, { schema });
    await migrate(db, migrations);
    this.#svc = new WorkspaceService(db);
  }

  /** The Worker authenticated the user and forwarded who they are; keep it on the connection. */
  onConnect(connection: Connection, ctx: ConnectionContext) {
    const actor = decodeActor(ctx.request.headers.get(ACTOR_HEADER));
    if (!actor) {
      connection.close(4401, "unauthenticated");
      return;
    }
    connection.setState({ actor } satisfies ConnState);
    this.publish(this.#service.ensureMember(actor));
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

  async run(actor: Actor, req: WorkspaceOp): Promise<unknown> {
    const svc = this.#service;
    this.publish(svc.ensureMember(actor));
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
          comments: svc.commentsFor(issue.id),
          subIssues: svc.subIssues(issue.id),
        };
      }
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
    }
  }

  // ---------- internals ----------

  private connActor(): Actor {
    const { connection } = getCurrentAgent();
    const actor = (connection as Connection<ConnState> | undefined)?.state?.actor;
    if (!actor) throw new Error("unauthenticated");
    return actor;
  }

  private publishResult<T extends { changes: Change[] }>({ changes, ...rest }: T) {
    this.publish(changes);
    return rest;
  }

  /** Broadcast changes to every connection; returns the newest version (or 0 if none). */
  private publish(changes: Change[]): number {
    if (changes.length === 0) return 0;
    this.broadcast(JSON.stringify({ type: "quolo:changes", changes } satisfies ChangeMessage));
    return changes[changes.length - 1]!.version;
  }
}
