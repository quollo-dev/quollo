# quollo

The no bullshit, minimal Jira/Linear replacement. Free & Hosted. https://quollo.dev

- Projects, issues, subtasks, relations, labels, comments
- List and board views, filters, full-text search
- Live updates, no refresh
- Read-only, user and admin roles
- MCP server at `https://quollo.dev/mcp`, so your agents can use it too

## Run it locally

Needs Node and pnpm.

```sh
pnpm install
cp apps/app/.dev.vars.example apps/app/.dev.vars
(cd apps/app && npx wrangler d1 migrations apply quollo-directory --local)
pnpm dev
```

Open http://localhost:5173 and use dev login.

`pnpm test`, `pnpm typecheck`, `pnpm lint` and `pnpm fmt` before sending changes.

## Stack

Cloudflare Workers, one Durable Object (SQLite) per workspace, D1 for accounts, React SPA.

## License

[AGPL-3.0](LICENSE)
