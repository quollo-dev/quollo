import { type Actor, LIMIT_HELP, type Role } from "../shared/model";

/** Global directory (D1): who exists, which workspaces exist, and who belongs where with which role. */

export type DirUser = { id: string; name: string; avatarUrl: string | null };
export type DirMembership = { workspaceId: string; slug: string; name: string; role: Role };

export async function getUser(db: D1Database, userId: string): Promise<DirUser | null> {
  return db
    .prepare("SELECT id, name, avatar_url AS avatarUrl FROM users WHERE id = ?")
    .bind(userId)
    .first<DirUser>();
}

export async function upsertUser(
  db: D1Database,
  u: { provider: string; subject: string; name: string; avatarUrl: string | null },
): Promise<DirUser & { sessionVersion: number; created: boolean }> {
  const now = Date.now();
  const row = await db
    .prepare(
      `INSERT INTO users (id, provider, subject, name, avatar_url, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider, subject) DO UPDATE SET name = excluded.name, avatar_url = excluded.avatar_url
       RETURNING id, name, avatar_url AS avatarUrl, session_version AS sessionVersion,
         created_at AS createdAt`,
    )
    .bind(crypto.randomUUID(), u.provider, u.subject, u.name, u.avatarUrl, now)
    .first<DirUser & { sessionVersion: number; createdAt: number }>();
  const { createdAt, ...user } = row!;
  // An update keeps the old created_at: only the insert that just ran carries `now`.
  return { ...user, created: createdAt === now };
}

/** Ends every session `userId` has: their cookies carry the old version from now on. */
export async function bumpSessionVersion(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare("UPDATE users SET session_version = session_version + 1 WHERE id = ?")
    .bind(userId)
    .run();
}

export async function listMemberships(db: D1Database, userId: string): Promise<DirMembership[]> {
  const { results } = await db
    .prepare(
      `SELECT w.id AS workspaceId, w.slug, w.name, m.role FROM memberships m
       JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY w.name`,
    )
    .bind(userId)
    .all<DirMembership>();
  return results;
}

/** Workspaces one user may create: each is a directory entry plus, once opened, a Durable Object. */
export const MAX_WORKSPACES_PER_USER = 10;

export class WorkspaceQuotaError extends Error {
  constructor() {
    super(`You can create up to ${MAX_WORKSPACES_PER_USER} workspaces. ${LIMIT_HELP}`);
  }
}

export async function createWorkspace(
  db: D1Database,
  ownerId: string,
  w: { slug: string; name: string },
): Promise<DirMembership> {
  const id = crypto.randomUUID();
  const now = Date.now();
  // The count and the insert are one statement, so concurrent creates can't pass the cap together.
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO workspaces (id, slug, name, created_by, created_at)
         SELECT ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM workspaces WHERE created_by = ?) < ?`,
      )
      .bind(id, w.slug, w.name, ownerId, now, ownerId, MAX_WORKSPACES_PER_USER),
    db
      .prepare(
        `INSERT INTO memberships (user_id, workspace_id, role, created_at)
         SELECT ?, ?, 'admin', ? WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?)`,
      )
      .bind(ownerId, id, now, id),
  ]);
  if (!inserted?.meta.changes) throw new WorkspaceQuotaError();
  return { workspaceId: id, slug: w.slug, name: w.name, role: "admin" };
}

/** The actor for `userId` inside `workspaceId`, or null if they are not a member. */
export async function resolveActor(
  db: D1Database,
  userId: string,
  workspaceId: string,
): Promise<Actor | null> {
  const row = await db
    .prepare(
      `SELECT u.id AS userId, u.name, u.avatar_url AS avatarUrl, m.role FROM memberships m
       JOIN users u ON u.id = m.user_id WHERE m.user_id = ? AND m.workspace_id = ?`,
    )
    .bind(userId, workspaceId)
    .first<Actor>();
  return row ?? null;
}
