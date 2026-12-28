import { createCollection, type Collection, type SyncConfig } from "@tanstack/db";
import { AgentClient } from "agents/client";
import { LocalCache } from "./local-cache";
import { api } from "../api";
import {
  CLOSE_REAUTHENTICATE,
  CLOSE_REVOKED,
  CLOSE_UNAUTHENTICATED,
  CONNECTION_EXPIRED,
  MAX_CONNECTION_AGE_MS,
} from "../../shared/model";
import type {
  AddCommentInput,
  Change,
  ChangeMessage,
  Comment,
  CommentsReply,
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
  UpdateProjectInput,
} from "../../shared/model";

type SyncParams = Parameters<SyncConfig<any, string>["sync"]>[0];

/**
 * Commit a sync transaction. Nothing here waits for it to become visible (commits apply in
 * order), but the receipt can reject: AbortError when cleanup abandons it, which is expected.
 */
function commit(sink: SyncParams) {
  const receipt = sink.commit();
  if (receipt !== true) {
    receipt.catch((e: unknown) => {
      if (!(e instanceof Error && e.name === "AbortError"))
        console.error("[quollo] sync commit failed", e);
    });
  }
}

/**
 * One live connection to a workspace Durable Object, feeding six TanStack DB collections.
 *
 * - Boot: render from the IndexedDB copy (LocalCache) if there is one, before the socket opens.
 * - On open: catch up from the change log since the cached/last version, else load a snapshot.
 * - On broadcast: apply changes in version order; a gap triggers a catch-up.
 * - Writes: optimistic in the collection, confirmed by an RPC; the handler resolves once the
 *   server's broadcast for that write has been applied, so optimistic → synced is seamless.
 * - Comments are not in the snapshot: `loadComments(issueId)` fetches one issue's thread;
 *   broadcasts keep every comment the client holds current.
 */
export class WorkspaceSync {
  readonly projects: Collection<Project, string>;
  readonly issues: Collection<Issue, string>;
  readonly members: Collection<Member, string>;
  readonly comments: Collection<Comment, string>;
  readonly labels: Collection<Label, string>;
  readonly relations: Collection<Relation, string>;

  private readonly client: AgentClient;
  private readonly cache: LocalCache;
  private readonly sinks = new Map<Entity, SyncParams>();
  private version = 0;
  private loaded = false;
  /** Resolves once rows are in place (from the cache or the first snapshot). */
  private readonly whenLoaded: Promise<void>;
  private markLoaded!: () => void;
  private readonly hydrated: Promise<void>;
  /** Issues whose comments were fetched this session; refetched after a snapshot reset. */
  private readonly commentIssues = new Set<string>();
  private readonly commentLoads = new Map<string, Promise<void>>();
  /** Server-confirmed comment id → issue id (the collection also holds optimistic rows). */
  private readonly syncedComments = new Map<string, string>();
  private buffer: Change[] = [];
  private catchingUp: Promise<void> | null = null;
  private waiters: { version: number; resolve: () => void }[] = [];
  private listeners = new Set<() => void>();
  /** Reconnects before the server's max connection age, so calls never hit an expired socket. */
  private renewTimer: ReturnType<typeof setTimeout> | undefined;
  /** Retries a failed load on the same socket; doubles from 2s each time, reset by success. */
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryDelay = 1_000;
  private lastMeCheck = 0;
  status: ConnectionStatus = "connecting";
  /**
   * True once this connection has caught up with the server (snapshot or change log). Until
   * then the rows may be a stale local copy: "not found" can only be trusted when this is true.
   */
  caughtUp = false;

  constructor(
    readonly workspaceId: string,
    userId: string,
  ) {
    this.whenLoaded = new Promise((resolve) => (this.markLoaded = resolve));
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
          await this.mutate("updateIssue", { id: m.key, ...m.changes });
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

    this.cache = new LocalCache(userId, workspaceId);
    this.hydrated = this.hydrate();

    this.client = new AgentClient({ agent: "Workspace", name: workspaceId, host: location.host });
    this.client.addEventListener("open", () => {
      this.setStatus("online");
      clearTimeout(this.retryTimer);
      this.retryDelay = 1_000;
      void this.load();
      clearTimeout(this.renewTimer);
      this.renewTimer = setTimeout(() => this.client.reconnect(), RENEW_AFTER_MS);
    });
    this.client.addEventListener("close", (e: CloseEvent) => {
      clearTimeout(this.renewTimer);
      clearTimeout(this.retryTimer);
      if (this.status === "revoked") return;
      this.caughtUp = false;
      this.setStatus("offline");
      // Not allowed in, or removed while connected: AgentClient stops reconnecting on these.
      if (e.code === CLOSE_UNAUTHENTICATED || e.code === CLOSE_REVOKED) return this.revoke();
      // Any other close reconnects and resyncs on "open". If we were removed meanwhile, the
      // Worker refuses the upgrade with a 403 the browser can't see (it's just another failed
      // attempt), so ask /api/me: that prunes the cache and moves the UI off this workspace.
      // Told to reauthenticate, our role may just have changed: always ask then, and again if
      // reconnecting fails, since we may have been removed in between.
      const reauthenticate = e.code === CLOSE_REAUTHENTICATE;
      if (reauthenticate || Date.now() - this.lastMeCheck > ME_CHECK_INTERVAL_MS) {
        this.lastMeCheck = reauthenticate ? 0 : Date.now();
        api.refreshMe();
      }
    });
    this.client.addEventListener("message", (e: MessageEvent) => this.onMessage(e.data));
  }

  // ---------- public API ----------

  createProject(input: CreateProjectInput) {
    return this.mutate("createProject", input);
  }

  /** Not optimistic: turning Backlog off also moves issues, which only the server does. */
  updateProject(input: UpdateProjectInput) {
    return this.mutate("updateProject", input);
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

  /**
   * Fetch one issue's comments into the collection (cached ones show meanwhile). Safe to call
   * often: requests in flight are shared.
   */
  loadComments(issueId: string): Promise<void> {
    this.commentIssues.add(issueId);
    let load = this.commentLoads.get(issueId);
    if (!load) {
      load = this.fetchComments(issueId)
        .catch((e) => console.error("[quollo] loading comments failed", e))
        .finally(() => this.commentLoads.delete(issueId));
      this.commentLoads.set(issueId, load);
    }
    return load;
  }

  search(query: string): Promise<Issue[]> {
    return this.client.call<Issue[]>("search", [query]);
  }

  /** Called whenever `status` or `caughtUp` changes. */
  onStatus(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  close() {
    clearTimeout(this.renewTimer);
    this.client.close();
    this.cache.close();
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
    } as unknown as Parameters<typeof createCollection<EntityRow[E], string>>[0]);
  }

  /** Show the cached copy, if any, before the socket is even open. */
  private async hydrate() {
    const cached = await this.cache.load();
    if (!cached || this.loaded) return;
    for (const [entity, sink] of this.sinks) {
      sink.begin({ snapshot: true });
      for (const value of cached.rows[entity]) sink.write({ type: "insert", value });
      commit(sink);
      sink.markReady();
    }
    for (const c of cached.rows.comment) this.syncedComments.set(c.id, c.issueId);
    this.version = cached.version;
    this.loaded = true;
    this.markLoaded();
  }

  private async load() {
    try {
      await this.hydrated;
      if (!this.loaded) await this.applySnapshot();
      else await this.catchUp();
      this.retryDelay = 1_000;
      if (this.status === "online") {
        this.caughtUp = true;
        this.notify();
      }
    } catch (e) {
      console.error("[quollo] sync failed", e);
      // e.g. rate limited: try again while this socket is still up, backing off so a lasting
      // failure doesn't loop every 2s. "open" cancels this and loads itself on reconnect.
      if (this.status === "online") {
        clearTimeout(this.retryTimer);
        this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
        this.retryTimer = setTimeout(
          () => this.status === "online" && void this.load(),
          this.retryDelay,
        );
      }
    }
  }

  private async applySnapshot() {
    const snap = await this.client.call<Snapshot>("snapshot", []);
    const rows: { [E in Exclude<Entity, "comment">]: EntityRow[E][] } = {
      project: snap.projects,
      issue: snap.issues,
      member: snap.members,
      label: snap.labels,
      relation: snap.relations,
    };
    const reset = this.loaded;
    for (const [entity, sink] of this.sinks) {
      if (entity === "comment") {
        // The snapshot can't vouch for comments: a reset drops them and refetches open threads.
        if (reset) {
          sink.begin({ snapshot: true });
          commit(sink);
          this.syncedComments.clear();
        }
        sink.markReady();
        continue;
      }
      sink.begin({ snapshot: true });
      for (const value of rows[entity]) sink.write({ type: "insert", value });
      commit(sink);
      sink.markReady();
    }
    this.version = snap.version;
    this.loaded = true;
    this.cache.replaceAll(snap.version, rows);
    if (reset) {
      this.cache.clearComments();
      for (const id of this.commentIssues) void this.loadComments(id);
    }
    this.markLoaded();
    this.drain();
  }

  private catchUp(): Promise<void> {
    this.catchingUp ??= (async () => {
      const changes = await this.client.call<Change[] | null>("changesSince", [this.version]);
      if (changes === null) await this.applySnapshot();
      else this.apply(changes);
    })().finally(() => {
      this.catchingUp = null;
      this.drain();
    });
    return this.catchingUp;
  }

  /** Apply broadcasts that arrived while loading or catching up. */
  private drain() {
    if (!this.loaded || this.catchingUp || this.buffer.length === 0) return;
    const pending = this.buffer
      .filter((c) => c.version > this.version)
      .toSorted((a, b) => a.version - b.version);
    this.buffer = [];
    if (pending.length === 0) return;
    if (pending[0]!.version > this.version + 1) void this.catchUp();
    else this.apply(pending);
  }

  private onMessage(data: unknown) {
    if (typeof data !== "string" || !data.startsWith('{"type":"quollo:changes"')) return;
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
      .toSorted((a, b) => a.version - b.version);
    if (fresh.length === 0) return;
    // Only each row's last change: a catch-up can hold several for one row (an issue edited
    // twice, an import re-run), and one sync transaction may not insert the same key twice.
    const byEntity = new Map<Entity, Map<string, Change>>();
    for (const c of fresh) {
      let rows = byEntity.get(c.entity);
      if (!rows) byEntity.set(c.entity, (rows = new Map()));
      rows.delete(c.row.id);
      rows.set(c.row.id, c);
    }
    for (const [entity, rows] of byEntity) {
      const sink = this.sinks.get(entity);
      if (!sink) continue;
      sink.begin();
      for (const c of rows.values()) {
        if (c.op === "delete") {
          // Comment deletes can name comments this client never loaded (unopened issues).
          // Ask syncedComments, not the collection: its has() also reflects optimistic state,
          // so a row this client is deleting optimistically would look absent already.
          if (c.entity !== "comment" || this.syncedComments.has(c.row.id))
            sink.write({ type: "delete", key: c.row.id });
        } else {
          const exists = sink.collection.has(c.row.id);
          sink.write({ type: exists ? "update" : "insert", value: c.row });
        }
        if (c.entity === "comment") {
          if (c.op === "delete") this.syncedComments.delete(c.row.id);
          else this.syncedComments.set(c.row.id, c.row.issueId);
        }
      }
      commit(sink);
    }
    this.version = fresh[fresh.length - 1]!.version;
    this.cache.applyChanges(fresh, this.version);
    this.waiters = this.waiters.filter((w) =>
      w.version <= this.version ? (w.resolve(), false) : true,
    );
  }

  private async fetchComments(issueId: string) {
    let reply: CommentsReply;
    for (let attempt = 0; ; attempt++) {
      reply = await this.client.call<CommentsReply>("comments", [issueId]);
      await this.whenLoaded;
      // The reply reflects a newer state than ours: bring the rest up to date first, or older
      // changes applied afterwards could overwrite these rows.
      if (reply.version > this.version) await this.catchUp();
      // Ours is now newer than the reply (changes caught up past it, or broadcasts folded into a
      // snapshot while waiting): its rows could resurrect or drop comments, so ask again.
      if (reply.version >= this.version || attempt >= 3) break;
    }
    const sink = this.sinks.get("comment");
    if (!sink) return;
    const keep = new Set(reply.comments.map((c) => c.id));
    sink.begin();
    for (const [id, owner] of this.syncedComments) {
      if (owner === issueId && !keep.has(id)) {
        sink.write({ type: "delete", key: id });
        this.syncedComments.delete(id);
      }
    }
    for (const c of reply.comments) {
      sink.write({ type: sink.collection.has(c.id) ? "update" : "insert", value: c });
      this.syncedComments.set(c.id, c.issueId);
    }
    commit(sink);
    this.cache.replaceComments(issueId, reply.comments);
  }

  /** Call a write RPC; resolve once its broadcast has been applied locally. */
  /** No longer a member: drop every row, here and in IndexedDB, and stop. */
  private revoke() {
    this.setStatus("revoked");
    this.client.close();
    for (const [entity, sink] of this.sinks) {
      sink.begin({ snapshot: true });
      commit(sink);
      if (entity === "comment") this.syncedComments.clear();
    }
    void this.cache.destroy();
    api.refreshMe();
  }

  private async mutate(method: string, input: unknown): Promise<unknown> {
    let result: { version: number };
    try {
      result = await this.client.call<{ version: number }>(method, [input]);
    } catch (e) {
      // The socket outlived its max age (e.g. the laptop slept through the renew timer). The
      // server did nothing and closes it right after this reply: retry once it has reconnected.
      if ((e as Error)?.message !== CONNECTION_EXPIRED) throw e;
      await new Promise((resolve) => this.client.addEventListener("open", resolve, { once: true }));
      result = await this.client.call<{ version: number }>(method, [input]);
    }
    if (result.version > this.version) {
      await new Promise<void>((resolve) => this.waiters.push({ version: result.version, resolve }));
    }
    return result;
  }

  private setStatus(s: ConnectionStatus) {
    this.status = s;
    this.notify();
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }
}

export type ConnectionStatus = "connecting" | "online" | "offline" | "revoked";

const RENEW_AFTER_MS = MAX_CONNECTION_AGE_MS - 5 * 60 * 1000;
const ME_CHECK_INTERVAL_MS = 30_000;
