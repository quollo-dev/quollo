import {
  type Actor,
  type Invite,
  LIMIT_HELP,
  type MemberWithRole,
  type Role,
} from "../shared/model";
import { randomToken } from "./auth";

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

// ---------- Members ----------

/** Everyone in the workspace, oldest member first. */
export async function listMembers(db: D1Database, workspaceId: string): Promise<MemberWithRole[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.name, u.avatar_url AS avatarUrl, m.role FROM memberships m
       JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at, u.name`,
    )
    .bind(workspaceId)
    .all<MemberWithRole>();
  return results;
}

/**
 * True when the membership `m` isn't its workspace's only admin. Part of the write itself, so two
 * admins demoting or removing each other at once can't leave none.
 */
const NOT_LAST_ADMIN = `(m.role <> 'admin' OR (SELECT count(*) FROM memberships o
  WHERE o.workspace_id = m.workspace_id AND o.role = 'admin') > 1)`;

/**
 * Demoting an admin also ends every open invite link: they have seen them all, and could use one
 * from another account to be admin again. False when nothing changed: not a member, or the only
 * admin.
 */
export async function setRole(
  db: D1Database,
  workspaceId: string,
  userId: string,
  role: Role,
): Promise<boolean> {
  const [, updated] = await db.batch([
    // First, while their old role still shows. Only if the demotion below will go through.
    db
      .prepare(
        `DELETE FROM invites WHERE workspace_id = ?3 AND ?1 <> 'admin' AND EXISTS
         (SELECT 1 FROM memberships m WHERE m.user_id = ?2 AND m.workspace_id = ?3
          AND m.role = 'admin' AND ${NOT_LAST_ADMIN})`,
      )
      .bind(role, userId, workspaceId),
    db
      .prepare(
        `UPDATE memberships AS m SET role = ?1 WHERE m.user_id = ?2 AND m.workspace_id = ?3
         AND (?1 = 'admin' OR ${NOT_LAST_ADMIN})`,
      )
      .bind(role, userId, workspaceId),
  ]);
  return (updated?.meta.changes ?? 0) > 0;
}

/**
 * Removes a member and, with them, every open invite link: they may have one, and could use it to
 * come straight back. False when nothing changed: not a member, or the only admin.
 */
export async function removeMembership(
  db: D1Database,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const [removed] = await db.batch([
    db
      .prepare(
        `DELETE FROM memberships AS m WHERE m.user_id = ? AND m.workspace_id = ?
         AND ${NOT_LAST_ADMIN}`,
      )
      .bind(userId, workspaceId),
    // Only if they are really gone: a refused removal keeps the links.
    db
      .prepare(
        `DELETE FROM invites WHERE workspace_id = ?1 AND NOT EXISTS
         (SELECT 1 FROM memberships WHERE workspace_id = ?1 AND user_id = ?2)`,
      )
      .bind(workspaceId, userId),
  ]);
  return (removed?.meta.changes ?? 0) > 0;
}

// ---------- Workspace ----------

export async function renameWorkspace(db: D1Database, id: string, name: string): Promise<void> {
  await db.prepare("UPDATE workspaces SET name = ? WHERE id = ?").bind(name, id).run();
}

/** Its memberships and invites go with it (ON DELETE CASCADE). */
export async function deleteWorkspace(db: D1Database, id: string): Promise<void> {
  await db.prepare("DELETE FROM workspaces WHERE id = ?").bind(id).run();
}

// ---------- Invite links ----------

/** Open links one workspace may have. */
export const MAX_INVITES = 20;

/** Null when the workspace already has `MAX_INVITES` open links. */
export async function createInvite(
  db: D1Database,
  workspaceId: string,
  role: Role,
  ttlMs: number,
): Promise<Invite | null> {
  const token = randomToken();
  const now = Date.now();
  const expiresAt = now + ttlMs;
  const [, inserted] = await db.batch([
    db
      .prepare("DELETE FROM invites WHERE workspace_id = ? AND expires_at <= ?")
      .bind(workspaceId, now),
    db
      .prepare(
        `INSERT INTO invites (token, workspace_id, role, created_at, expires_at)
         SELECT ?1, ?2, ?3, ?4, ?5
         WHERE (SELECT count(*) FROM invites WHERE workspace_id = ?2) < ?6`,
      )
      .bind(token, workspaceId, role, now, expiresAt, MAX_INVITES),
  ]);
  return inserted?.meta.changes ? { token, role, expiresAt } : null;
}

/** The workspace's links that still work, newest first. */
export async function listInvites(db: D1Database, workspaceId: string): Promise<Invite[]> {
  const { results } = await db
    .prepare(
      `SELECT token, role, expires_at AS expiresAt FROM invites
       WHERE workspace_id = ? AND expires_at > ? ORDER BY created_at DESC`,
    )
    .bind(workspaceId, Date.now())
    .all<Invite>();
  return results;
}

export async function revokeInvite(
  db: D1Database,
  workspaceId: string,
  token: string,
): Promise<void> {
  await db
    .prepare("DELETE FROM invites WHERE workspace_id = ? AND token = ?")
    .bind(workspaceId, token)
    .run();
}

/** The workspace a link leads to and the role it gives, or null once it no longer works. */
export async function getInvite(db: D1Database, token: string): Promise<DirMembership | null> {
  return db
    .prepare(
      `SELECT w.id AS workspaceId, w.slug, w.name, i.role FROM invites i
       JOIN workspaces w ON w.id = i.workspace_id WHERE i.token = ? AND i.expires_at > ?`,
    )
    .bind(token, Date.now())
    .first<DirMembership>();
}

/**
 * Joins `userId` to the link's workspace. Someone already in it keeps the role they have. Null when
 * the link no longer works, checked by the insert itself: it may be revoked at the same moment.
 */
export async function acceptInvite(
  db: D1Database,
  token: string,
  userId: string,
): Promise<DirMembership | null> {
  const now = Date.now();
  const [, joined] = await db.batch<DirMembership>([
    db
      .prepare(
        `INSERT INTO memberships (user_id, workspace_id, role, created_at)
         SELECT ?, workspace_id, role, ? FROM invites WHERE token = ? AND expires_at > ?
         ON CONFLICT DO NOTHING`,
      )
      .bind(userId, now, token, now),
    db
      .prepare(
        `SELECT w.id AS workspaceId, w.slug, w.name, m.role FROM invites i
         JOIN workspaces w ON w.id = i.workspace_id
         JOIN memberships m ON m.workspace_id = w.id AND m.user_id = ?
         WHERE i.token = ? AND i.expires_at > ?`,
      )
      .bind(userId, token, now),
  ]);
  return joined?.results[0] ?? null;
}
