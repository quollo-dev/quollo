# quollo

The no bullshit, minimal Jira/Linear replacement. Free & Hosted. https://quollo.dev

[Try the demo](https://quollo.dev/demo), no sign-up needed.

Just what you need to track work:

- Issues with status, priority, assignee, due date, labels and subtasks
- Comments, relations, list and board views, filters and search
- Updates live, no refresh
- MCP server at `https://quollo.dev/mcp` for your agents
- Moving from Linear or Jira? Have your agent import your issues, with their comments, subtasks and relations

No:

- No custom workflows: Backlog, Todo, In Progress, Done, Canceled. That's it.
- No estimates, story points or sprint ceremonies
- No email spam
- No activity feeds or audit logs
- No configuration screens to get lost in

## Run it locally

Needs Node and pnpm.

```sh
pnpm install
cp .dev.vars.example .dev.vars
pnpm wrangler d1 migrations apply quollo-directory --local
pnpm dev
```

Open http://localhost:5173, choose Sign in and use dev login.

`pnpm test`, `pnpm typecheck`, `pnpm lint` and `pnpm fmt` before sending changes.

## Stack

Cloudflare Workers, one Durable Object (SQLite) per workspace, D1 for accounts, React SPA.

About 10k lines of code (tests aside).

## License

[AGPL-3.0](LICENSE)
