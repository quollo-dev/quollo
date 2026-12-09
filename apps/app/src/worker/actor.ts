import { ROLES, type Actor } from "../shared/model";

/** Header the Worker sets after authenticating; the DO is only reachable through the Worker's checks. */
export const ACTOR_HEADER = "x-quollo-actor";

export function encodeActor(actor: Actor): string {
  return encodeURIComponent(JSON.stringify(actor));
}

export function decodeActor(value: string | null): Actor | null {
  if (!value) return null;
  try {
    const a = JSON.parse(decodeURIComponent(value)) as Actor;
    if (typeof a.userId !== "string" || !ROLES.includes(a.role)) return null;
    return a;
  } catch {
    return null;
  }
}
