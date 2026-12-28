import { SELF, env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { expect } from "vitest";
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

export async function devLogin(name: string) {
  const res = await SELF.fetch("https://quollo.test/api/dev-login", {
    method: "POST",
    body: JSON.stringify({ name }),
    // Each sign-in from its own address, so the per-IP sign-in limit never trips across tests.
    headers: { "content-type": "application/json", "cf-connecting-ip": uniqueName("ip") },
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const { user } = await res.json<{ user: { id: string } }>();
  return { cookie, userId: user.id };
}

export const ORIGIN = "https://quollo.test";
export const REDIRECT = "http://localhost:9/cb";

function b64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]!);

/** Registers a public MCP client and opens its consent page as the signed-in user. */
export async function startAuthorization(cookie: string, scope = "mcp") {
  const reg = await SELF.fetch(`${ORIGIN}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": uniqueName("ip") },
    body: JSON.stringify({
      client_name: "Test agent",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(reg.status).toBe(201);
  const { client_id } = await reg.json<{ client_id: string }>();
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT,
    scope,
    state: "xyz",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  const page = await SELF.fetch(`${ORIGIN}/authorize?${query}`, {
    headers: { cookie },
    redirect: "manual",
  });
  return { client_id, verifier, query, page };
}

/** Answers a consent page; returns the redirect back to the client. */
export async function decide(
  cookie: string,
  page: Response,
  decision: "approve" | "deny",
): Promise<URL> {
  expect(page.status).toBe(200);
  const html = await page.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)![1]!;
  const user = /name="user" value="([^"]+)"/.exec(html)![1]!;
  const res = await SELF.fetch(`${ORIGIN}/authorize`, {
    method: "POST",
    headers: { cookie: [cookie, ...cookiesOf(page)].join("; ") },
    body: new URLSearchParams({ handle, user, decision }),
    redirect: "manual",
  });
  expect(res.status).toBe(302);
  return new URL(res.headers.get("location")!);
}

/** The full MCP sign-in a client does: register, consent as `cookie`'s user, exchange the code. */
export async function mcpToken(cookie: string, scope = "mcp"): Promise<string> {
  const { client_id, verifier, page } = await startAuthorization(cookie, scope);
  const back = await decide(cookie, page, "approve");
  expect(back.searchParams.get("state")).toBe("xyz");
  const res = await SELF.fetch(`${ORIGIN}/oauth/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: back.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      client_id,
      code_verifier: verifier,
      resource: `${ORIGIN}/mcp`,
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json<{ access_token: string }>()).access_token;
}
