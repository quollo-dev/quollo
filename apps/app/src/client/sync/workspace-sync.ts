import { createCollection, type Collection, type SyncConfig } from "@tanstack/db";
import { AgentClient } from "agents/client";
import type {
  AddCommentInput,
  Change,
  ChangeMessage,
  Comment,
  CreateIssueInput,
  CreateProjectInput,
  Entity,
  EntityRow,
  Issue,
  Label,
  Member,
  Project,
  Relation,
  RelationInput,
  Snapshot,
  UpdateIssueInput,
} from "../../shared/model";

type SyncParams = Parameters<SyncConfig<any, string>["sync"]>[0];

/**
 * One live connection to a workspace Durable Object, feeding six TanStack DB collections.
 *
 * - On open: load a snapshot (or catch up from the change log after a reconnect).
 * - On broadcast: apply changes in version order; a gap triggers a catch-up.
 * - Writes: optimistic in the collection, confirmed by an RPC; the handler resolves once the
 *   server's broadcast for that write has been applied, so optimistic → synced is seamless.
 */
export class WorkspaceSync {
  readonly projects: Collection<Project, string>;
  readonly issues: Collection<Issue, string>;
  readonly members: Collection<Member, string>;
  readonly comments: Collection<Comment, string>;
  readonly labels: Collection<Label, string>;
  readonly relations: Collection<Relation, string>;

  private readonly client: AgentClient;
  private readonly sinks = new Map<Entity, SyncParams>();
  private version = 0;
  private loaded = false;
  private buffer: Change[] = [];
  private catchingUp: Promise<void> | null = null;
  private waiters: { version: number; resolve: () => void }[] = [];
  private listeners = new Set<(s: ConnectionStatus) => void>();
  status: ConnectionStatus = "connecting";

  constructor(readonly workspaceId: string) {
    this.projects = this.collection<"project">("project", {});
    this.members = this.collection<"member">("member", {});
    this.issues = this.collection<"issue">("issue", {
      onInsert: async ({ transaction }) => {
        for (const m of transaction.mutations) {
          const {
            id,
            projectId,
            title,
            description,
            status,
            priority,
            assigneeId,
            parentId,
            dueDate,
            labelIds,
          } = m.modified;
          await this.mutate("createIssue", {
            id,
            projectId,
            title,
            description,
            status,
            priority,
            assigneeId,
            parentId,
            dueDate,
            labelIds,
          } satisfies CreateIssueInput);
        }
      },
      onUpdate: async ({ transaction }) => {
        for (const m of transaction.mutations) {
          await this.mutate("updateIssue", { id: m.key, ...m.changes } as UpdateIssueInput);
        }
      },
      onDelete: async ({ transaction }) => {
        for (const m of transaction.mutations) await this.mutate("deleteIssue", { id: m.key });
      },
    });
    this.comments = this.collection<"comment">("comment", {
      onInsert: async ({ transaction }) => {
        for (const m of transaction.mutations) {
          const { id, issueId, body } = m.modified;
          await this.mutate("addComment", { id, issueId, body } satisfies AddCommentInput);
        }
      },
      onDelete: async ({ transaction }) => {
        for (const m of transaction.mutations) await this.mutate("deleteComment", { id: m.key });
      },
    });
    this.labels = this.collection<"label">("label", {
      onInsert: async ({ transaction }) => {
        for (const m of transaction.mutations) {
          const { id, name, color } = m.modified;
          await this.mutate("createLabel", { id, name, color });
        }
      },
      onUpdate: async ({ transaction }) => {
        for (const m of transaction.mutations)
          await this.mutate("updateLabel", { id: m.key, ...m.changes });
      },
      onDelete: async ({ transaction }) => {
        for (const m of transaction.mutations) await this.mutate("deleteLabel", { id: m.key });
      },
    });
    this.relations = this.collection<"relation">("relation", {
      onInsert: async ({ transaction }) => {
        for (const m of transaction.mutations) {
          const { fromId, toId, type } = m.modified;
          await this.mutate("addRelation", { fromId, toId, type } satisfies RelationInput);
        }
      },
      onDelete: async ({ transaction }) => {
        for (const m of transaction.mutations) {
          const { fromId, toId, type } = m.original;
          await this.mutate("removeRelation", { fromId, toId, type } satisfies RelationInput);
        }
      },
    });

    this.client = new AgentClient({ agent: "Workspace", name: workspaceId, host: location.host });
    this.client.addEventListener("open", () => {
      this.setStatus("online");
      void this.load();
    });
    this.client.addEventListener("close", () => this.setStatus("offline"));
    this.client.addEventListener("message", (e: MessageEvent) => this.onMessage(e.data));
  }

  // ---------- public API ----------

  createProject(input: CreateProjectInput) {
    return this.mutate("createProject", input);
  }

  /** Not optimistic: the UI confirms first, and many rows go at once. */
  deleteProject(id: string) {
    return this.mutate("deleteProject", { id });
  }

  /** Creates (or finds, by name) a label and waits until it is in the collection. */
  async createLabel(name: string): Promise<Label> {
    const { label } = (await this.mutate("createLabel", { name })) as { label: Label };
    return label;
  }

  search(query: string): Promise<Issue[]> {
    return this.client.call("search", [query]) as Promise<Issue[]>;
  }

  onStatus(fn: (s: ConnectionStatus) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  close() {
    this.client.close();
    for (const c of [
      this.projects,
      this.issues,
      this.members,
      this.comments,
      this.labels,
      this.relations,
    ])
      void c.cleanup();
  }

  // ---------- sync ----------

  private collection<E extends Entity>(
    entity: E,
    handlers: Pick<
      Parameters<typeof createCollection<EntityRow[E], string>>[0],
      "onInsert" | "onUpdate" | "onDelete"
    >,
  ): Collection<EntityRow[E], string> {
    return createCollection<EntityRow[E], string>({
      id: `${this.workspaceId}:${entity}`,
      getKey: (row: EntityRow[E]) => row.id,
      startSync: true,
      gcTime: 0,
      sync: {
        sync: (params: SyncParams) => {
          this.sinks.set(entity, params);
          return () => this.sinks.delete(entity);
        },
      },
      ...handlers,
    } as unknown as Parameters<
      typeof createCollection<EntityRow[E], string>
    >[0]) as unknown as Collection<EntityRow[E], string>;
  }

  private async load() {
    try {
      if (!this.loaded) return await this.applySnapshot();
      await this.catchUp();
    } catch (e) {
      console.error("[quolo] sync failed", e);
    }
  }

  private async applySnapshot() {
    const snap = (await this.client.call("snapshot", [])) as Snapshot;
    const rows: { [E in Entity]: EntityRow[E][] } = {
      project: snap.projects,
      issue: snap.issues,
      member: snap.members,
      comment: snap.comments,
      label: snap.labels,
      relation: snap.relations,
    };
    for (const [entity, sink] of this.sinks) {
      sink.begin({ snapshot: true });
      for (const value of rows[entity]) sink.write({ type: "insert", value });
      sink.commit();
      sink.markReady();
    }
    this.version = snap.version;
    this.loaded = true;
    const pending = this.buffer.filter((c) => c.version > this.version);
    this.buffer = [];
    this.apply(pending);
  }

  private catchUp(): Promise<void> {
    this.catchingUp ??= (async () => {
      const changes = (await this.client.call("changesSince", [this.version])) as Change[] | null;
      if (changes === null) await this.applySnapshot();
      else this.apply(changes);
    })().finally(() => {
      this.catchingUp = null;
    });
    return this.catchingUp;
  }

  private onMessage(data: unknown) {
    if (typeof data !== "string" || !data.startsWith('{"type":"quolo:changes"')) return;
    const { changes } = JSON.parse(data) as ChangeMessage;
    if (!this.loaded || this.catchingUp) {
      this.buffer.push(...changes);
      return;
    }
    const first = changes[0];
    if (first && first.version > this.version + 1) {
      // Missed something (e.g. a dropped frame): fetch the gap, then these are applied via the log.
      void this.catchUp();
      return;
    }
    this.apply(changes);
  }

  private apply(changes: Change[]) {
    const fresh = changes
      .filter((c) => c.version > this.version)
      .sort((a, b) => a.version - b.version);
    if (fresh.length === 0) return;
    const byEntity = new Map<Entity, Change[]>();
    for (const c of fresh) byEntity.set(c.entity, [...(byEntity.get(c.entity) ?? []), c]);
    for (const [entity, list] of byEntity) {
      const sink = this.sinks.get(entity);
      if (!sink) continue;
      sink.begin();
      for (const c of list) {
        if (c.op === "delete") sink.write({ type: "delete", key: c.row.id });
        else {
          const exists = sink.collection.has(c.row.id);
          sink.write({ type: exists ? "update" : "insert", value: c.row });
        }
      }
      sink.commit();
    }
    this.version = fresh[fresh.length - 1]!.version;
    this.waiters = this.waiters.filter((w) =>
      w.version <= this.version ? (w.resolve(), false) : true,
    );
  }

  /** Call a write RPC; resolve once its broadcast has been applied locally. */
  private async mutate(method: string, input: unknown): Promise<unknown> {
    const result = (await this.client.call(method, [input])) as { version: number };
    if (result.version > this.version) {
      await new Promise<void>((resolve) => this.waiters.push({ version: result.version, resolve }));
    }
    return result;
  }

  private setStatus(s: ConnectionStatus) {
    this.status = s;
    for (const fn of this.listeners) fn(s);
  }
}

export type ConnectionStatus = "connecting" | "online" | "offline";
