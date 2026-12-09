# quollo — tech stack

All TypeScript. One Cloudflare Worker serves the SPA, the live connection, and MCP.

## Stack

| Layer           | Choice                                                                                                                                                                        | Why                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Runtime         | Cloudflare Workers                                                                                                                                                            | Edge, free tier, no servers                                                          |
| Workspace state | One Durable Object per workspace, built on the Agents SDK `Agent` class (`agents` 0.35)                                                                                       | SQLite + WebSockets + single writer in one place; `@callable` RPC over the WebSocket |
| Search          | SQLite FTS5 inside the DO                                                                                                                                                     | Officially supported in DO SQLite                                                    |
| Directory       | D1                                                                                                                                                                            | Global identity → workspace memberships                                              |
| Files (later)   | R2                                                                                                                                                                            | No egress fees                                                                       |
| HTTP            | Hono                                                                                                                                                                          | Small, Workers-native                                                                |
| DB access       | Drizzle 0.45 (`durable-sqlite`) + raw SQL for FTS5                                                                                                                            | Typed schema and migrations; 1.0 is still RC                                         |
| Validation      | Zod 4                                                                                                                                                                         | One schema set for RPC, MCP tools, and frontend                                      |
| MCP             | `createMcpHandler` (`agents/mcp/server`) + `@modelcontextprotocol/server` pinned to the version `agents` requires                                                             | Current recommended path (`McpAgent` is deprecated); stateless                       |
| Login           | Separate auth Worker: `@cloudflare/workers-oauth-provider` 1.x (`OAuthAuthorizationServer`, KV) with GitHub/Google via `beginUpstream()`; the app is an `OAuthResourceServer` | No passwords; one sign-in for web and MCP. Scaffold uses dev login + a dev MCP token |
| Frontend        | Vite 8 + React 19 + React Compiler (via `@rolldown/plugin-babel` + `reactCompilerPreset()`)                                                                                   | Ecosystem; agents write it well                                                      |
| Routing         | TanStack Router                                                                                                                                                               | Typed URL search params → shareable filtered views                                   |
| Client data     | TanStack DB                                                                                                                                                                   | Live queries + optimistic writes with auto-rollback                                  |
| UI              | Tailwind v4 with semantic theme tokens (dark/light), own small components, `lucide-react` icons, `cmdk` palette                                                               | Few dependencies; components live in the repo                                        |
| Markdown        | textarea editor + `react-markdown` / `remark-gfm` rendering                                                                                                                   | Minimal; rich editor later if needed                                                 |
| Lint / format   | Oxlint + Oxfmt                                                                                                                                                                | Same Oxc toolchain as Vite 8                                                         |
| Tests           | Vitest 5 + `@cloudflare/vitest-plugin` (`cloudflareTest()`)                                                                                                                   | Runs in the real Workers runtime, DOs included                                       |
| Language        | TypeScript 7 (native compiler)                                                                                                                                                | Fast typecheck                                                                       |

No meta-framework, no SSR (logged-in app), no global state library.

## Sync model

Server-authoritative, no offline.

1. **Open** — client loads a snapshot of the workspace into TanStack DB; filters and search over open issues run client-side.
2. **Write** — client applies the change optimistically and calls a `@callable` method over the WebSocket.
3. **Confirm** — the DO validates (role, schema), writes SQLite, assigns a version, and broadcasts the delta to all connections.
4. **Reconnect** — client requests changes since its version from a trimmed change log; if too old, reloads the snapshot.

Don't use `Agent.setState()` for issues — it broadcasts the whole state. Broadcast deltas instead.

Read-only connections in the Agents SDK only block `setState()`. Since we don't use it, **every write checks the role itself** (in the service layer).

UI, MCP, and any future API call the same service layer inside the DO, so agent changes appear live in the UI.

## Considered and rejected

- **Postgres** — cost and ops.
- **Erlang / Elixir (Phoenix LiveView)** — good fit for realtime, but needs an always-on server.
- **Zero** — needs Postgres with logical replication and a Node server.
- **LiveStore** — event-sourced, per-user stores; sharing is awkward.
- **No-framework frontend** — we'd rebuild state, re-rendering, and sync ourselves.
- **Solid** — faster, but smaller ecosystem and weaker agent output.

## Costs

| Plan             | Key limits                                                                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Free             | 100k Worker req/day · 100k DO req/day · 100k SQLite rows written/day · 5 GB storage, 1 GB per DO. Over a limit → requests **fail** until 00:00 UTC. |
| Paid ($5/mo min) | 10M Worker req/mo (+$0.30/M) · 1M DO req/mo (+$0.15/M) · 50M rows written/mo (+$1/M) · 25B rows read/mo · 10 GB per DO                              |

WebSockets: incoming messages billed 20:1, outgoing free, hibernated connections cost nothing.

Estimate: small team **$0/yr** on free · **~$60/yr** on paid (recommended once public) · ~2k active users **~$120/yr**. At scale, rows written dominate — keep indexes and FTS triggers lean.

## Risks

- **TanStack DB is 1.0 RC** — fallback: MobX (what Linear uses); only the client store layer changes.
- **Oxfmt is beta** — fallback: Biome.
- **Cloudflare lock-in** — self-hosting means `workerd`, which is possible but awkward.
- **Compatibility date** — the test runtime bundles an older workerd, so `compatibility_date` stays at the newest date it supports (2026-08-15).
- **Decorators** — Oxc can't transform TC39 decorators yet; the `agents/vite` plugin does it. Don't enable `experimentalDecorators`.
