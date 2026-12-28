import {
  clear,
  createObjectStore,
  deleteDatabase,
  executeTransaction,
  getAll,
  getByKey,
  openDatabase,
} from "@tanstack/db";
import type { Change, Entity, EntityRow } from "../../shared/model";

/**
 * A copy of one workspace in IndexedDB, so a returning visit renders at once and then only
 * fetches the changes since `version`. Only an accelerator: every failure is logged and ignored,
 * and the server stays the source of truth.
 *
 * One database per user and workspace (`quollo:<userId>:<workspaceId>`): one store per entity,
 * keyed by row id, plus `meta` for the version.
 */

/** Bump whenever a row shape in shared/model changes: an older cache is then dropped. */
const CACHE_SCHEMA = 2;
const PREFIX = "quollo:";
const ENTITIES = ["project", "issue", "member", "comment", "label", "relation"] as const;
const META = "meta";
const BY_ISSUE = "byIssue";

export type CachedRows = { [E in Entity]: EntityRow[E][] };
export type CachedWorkspace = { version: number; rows: CachedRows };

const supported = () => typeof indexedDB !== "undefined";

export class LocalCache {
  private readonly name: string;
  private db: Promise<IDBDatabase | null>;
  /** Writes run one after another, so the stored version never runs ahead of its rows. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(userId: string, workspaceId: string) {
    this.name = `${PREFIX}${userId}:${workspaceId}`;
    this.db = this.open();
  }

  private async open(): Promise<IDBDatabase | null> {
    if (!supported()) return null;
    try {
      const db = await openDatabase(this.name, CACHE_SCHEMA, (fresh, _old, _new, upgrade) => {
        // A schema bump drops everything; the next visit reloads a snapshot.
        for (const store of Array.from(fresh.objectStoreNames)) fresh.deleteObjectStore(store);
        for (const e of ENTITIES) createObjectStore(fresh, e);
        createObjectStore(fresh, META);
        // Reconciling one issue's comments must not scan every cached comment.
        upgrade.objectStore("comment").createIndex(BY_ISSUE, "issueId");
      });
      // Let a sign-out (or a newer tab's schema) delete/upgrade the database without waiting
      // for this tab: later writes then just fail and are logged.
      db.addEventListener("versionchange", () => {
        db.close();
        this.db = Promise.resolve(null);
      });
      return db;
    } catch (e) {
      console.warn("[quollo] local cache unavailable", e);
      return null;
    }
  }

  /** The cached workspace, or null when there is none (first visit, schema change, failure). */
  async load(): Promise<CachedWorkspace | null> {
    const db = await this.db;
    if (!db) return null;
    try {
      return await executeTransaction(db, [...ENTITIES, META], "readonly", async (_tx, stores) => {
        const version = await getByKey<number>(stores[META]!, "version");
        if (version === undefined) return null;
        const lists = await Promise.all(ENTITIES.map((e) => getAll(stores[e]!)));
        const rows = Object.fromEntries(ENTITIES.map((e, i) => [e, lists[i]])) as CachedRows;
        return { version, rows };
      });
    } catch (e) {
      console.warn("[quollo] local cache read failed", e);
      return null;
    }
  }

  /** Apply changes and record the new version, in one transaction. */
  applyChanges(changes: Change[], version: number) {
    this.write((stores) => {
      for (const c of changes) {
        if (c.op === "delete") stores[c.entity]!.delete(c.row.id);
        else stores[c.entity]!.put(c.row, c.row.id);
      }
      stores[META]!.put(version, "version");
    });
  }

  /** Replace everything except comments with a snapshot (comments are reconciled per issue). */
  replaceAll(version: number, rows: Omit<CachedRows, "comment">) {
    this.write((stores) => {
      for (const e of ENTITIES) {
        if (e === "comment") continue;
        stores[e]!.clear();
        for (const row of rows[e]) stores[e]!.put(row, row.id);
      }
      stores[META]!.put(version, "version");
    });
  }

  /** Make one issue's cached comments exactly `comments`. */
  replaceComments(issueId: string, comments: EntityRow["comment"][]) {
    this.write(async (stores) => {
      const store = stores.comment!;
      const keep = new Set(comments.map((c) => c.id));
      const ids = await new Promise<IDBValidKey[]>((resolve, reject) => {
        const req = store.index(BY_ISSUE).getAllKeys(issueId);
        req.addEventListener("success", () => resolve(req.result));
        req.addEventListener("error", () => reject(req.error));
      });
      for (const id of ids) if (!keep.has(id as string)) store.delete(id);
      for (const c of comments) store.put(c, c.id);
    });
  }

  /** Drop every cached comment (after a snapshot reset, which can't vouch for them). */
  clearComments() {
    this.write((stores) => clear(stores.comment!));
  }

  /** Delete this workspace's cache (e.g. membership revoked). */
  async destroy() {
    const db = await this.db;
    db?.close();
    this.db = Promise.resolve(null);
    if (supported()) await deleteDatabase(this.name).catch(() => {});
  }

  close() {
    void this.db.then((db) => db?.close());
  }

  private write(fn: (stores: Record<string, IDBObjectStore>) => unknown) {
    const prev = this.queue;
    this.queue = (async () => {
      await prev;
      const db = await this.db;
      if (!db) return;
      try {
        await executeTransaction(db, [...ENTITIES, META], "readwrite", (_tx, stores) => fn(stores));
      } catch (e) {
        console.warn("[quollo] local cache write failed", e);
      }
    })();
  }
}

/** Delete every quollo cache in this browser (sign-out, or the session ended). */
export async function clearAllCaches() {
  if (!supported() || !indexedDB.databases) return;
  const dbs = await indexedDB.databases().catch(() => []);
  await Promise.all(
    dbs
      .filter((d) => d.name?.startsWith(PREFIX))
      .map((d) => deleteDatabase(d.name!).catch(() => {})),
  );
}

/**
 * Delete every cache but `userId`'s of the workspaces in `keep`: membership revoked, workspace
 * gone, or left by someone else (a session that ended while a demo is open, a demo since left).
 */
export async function pruneCaches(userId: string, keep: string[]) {
  if (!supported() || !indexedDB.databases) return;
  const keepNames = new Set(keep.map((id) => `${PREFIX}${userId}:${id}`));
  const dbs = await indexedDB.databases().catch(() => []);
  await Promise.all(
    dbs
      .filter((d) => d.name?.startsWith(PREFIX) && !keepNames.has(d.name))
      .map((d) => deleteDatabase(d.name!).catch(() => {})),
  );
}
