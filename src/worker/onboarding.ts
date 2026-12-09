import { getAgentByName } from "agents";
import { deriveProjectKey, slugify } from "../shared/model";
import { type DirMembership, createWorkspace, resolveActor } from "./directory";

/** True when `e` is D1 refusing a duplicate workspace slug. */
export const isSlugTaken = (e: unknown) => String(e).includes("UNIQUE");

/** A workspace whose first project is named after it, so issues can be filed at once. */
export async function createWorkspaceWithProject(
  env: Env,
  userId: string,
  w: { slug: string; name: string },
): Promise<DirMembership> {
  const ws = await createWorkspace(env.DIRECTORY, userId, w);
  await createFirstProject(env, userId, ws);
  return ws;
}

/**
 * Best effort: without it the workspace still works, and its empty state offers to create one.
 */
async function createFirstProject(env: Env, userId: string, ws: DirMembership) {
  try {
    const actor = await resolveActor(env.DIRECTORY, userId, ws.workspaceId);
    if (!actor) return;
    const stub = await getAgentByName(env.Workspace, ws.workspaceId);
    // The RPC stub types `run` loosely; the call is a promise at runtime.
    const result: unknown = await Promise.resolve(
      stub.run(actor, {
        op: "createProject",
        input: { name: ws.name, key: deriveProjectKey(ws.name) },
      }),
    );
    if (result && typeof result === "object" && "error" in result)
      console.error("first project not created", result.error);
  } catch (e) {
    console.error("first project not created", e);
  }
}

/** Tries before giving up on a free slug: the bare handle, then random suffixes. */
const SLUG_ATTEMPTS = 6;

const randomSuffix = () => {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => alphabet[b % 36]).join("");
};

/**
 * A user's very first sign-in creates a workspace, so they land on a board without having to
 * name anything. Only the first: someone later removed from every workspace isn't given another,
 * and two racing first sign-ins can't both create one (only one inserted the user). The URL comes from their handle (`/jane-doe`, or `/jane-doe-x7k2` when taken).
 * Best effort: sign-in still succeeds without it, and the home page offers to create one.
 */
export async function ensureFirstWorkspace(
  env: Env,
  user: { id: string; name: string; created: boolean },
  handle: string,
): Promise<void> {
  if (!user.created) return;
  try {
    const base = slugify(handle);
    for (let i = 0; i < SLUG_ATTEMPTS; i++) {
      const slug = i === 0 ? base : `${base}-${randomSuffix()}`;
      try {
        await createWorkspaceWithProject(env, user.id, { slug, name: user.name.slice(0, 80) });
        return;
      } catch (e) {
        if (!isSlugTaken(e)) throw e;
      }
    }
    console.error("first workspace not created: no free slug for", base);
  } catch (e) {
    console.error("first workspace not created", e);
  }
}
