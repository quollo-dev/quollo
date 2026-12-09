import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { drizzle } from "drizzle-orm/durable-sqlite";
import type { Actor } from "../src/shared/model";
import * as schema from "../src/worker/db/schema";
import { type ServiceOptions, WorkspaceService } from "../src/worker/service/workspace-service";
import type { WorkspaceAgent } from "../src/worker/workspace";

let n = 0;
export const uniqueName = (p: string) => `${p}-${Date.now().toString(36)}-${n++}`;

export const actor = (role: Actor["role"] = "admin", userId = "u-admin"): Actor => ({
  userId,
  role,
  name: userId,
  avatarUrl: null,
});

/** A fresh workspace DO (migrated via onStart) plus a service bound to its storage. */
export async function workspace() {
  const stub = await getAgentByName(env.Workspace, uniqueName("ws"));
  const withService = <T>(fn: (svc: WorkspaceService) => T, opts?: ServiceOptions) =>
    runInDurableObject(stub, (_i: WorkspaceAgent, state) =>
      fn(new WorkspaceService(drizzle(state.storage, { schema }), opts)),
    );
  /** Raw SQL against the workspace's storage, e.g. EXPLAIN QUERY PLAN. */
  const rawSql = (query: string, ...bindings: unknown[]) =>
    runInDurableObject(stub, (_i: WorkspaceAgent, state) =>
      state.storage.sql.exec(query, ...bindings).toArray(),
    );
  return { stub, withService, rawSql };
}

/**
 * The error message of a failed call, or null: a rejection, or `WorkspaceAgent.run`'s `{ error }`
 * answer for a ServiceError. Durable Object RPC promises reject "remotely", and
 * `expect(...).rejects` leaves an unhandled copy behind, so catch explicitly.
 */
export async function errorOf(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    const result = await fn();
    if (typeof result === "object" && result !== null && "error" in result)
      return (result as { error: { message: string } }).error.message;
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}
