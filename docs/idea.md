# quollo — idea

A minimal, free, open-source (AGPL) replacement for Linear/Jira. AI-first: agents are first-class users via MCP.

## Principles

- **Bare essentials only.** Every feature must earn its place. Saying no is the default.
- **Fast & live.** Linear-style instant UI; changes appear for everyone without refresh. No offline mode.
- **Cheap.** Runs on Cloudflare's free tier; ~$5/month once public.
- **AI-first.** The MCP server is a primary interface, not an add-on. Users bring their own models — no server-side LLM costs.

## Scope — v1

- **Workspaces** — a user can belong to several; roles are per workspace.
- **Roles** — `read-only`, `user`, `admin`. Nothing else.
- **Auth** — OAuth (GitHub / Google). No passwords.
- **Projects** — each has a key, issues get IDs like `QUO-123`.
- **Issues** — title, markdown description, assignee, priority, status, due date, labels.
- **Statuses** — fixed: Backlog → Todo → In Progress → Done → Canceled. Backlog can be disabled per project.
- **Hierarchy** — parent / sub-issues.
- **Relations** — blocks / blocked by, related, duplicate of.
- **Comments** — markdown.
- **Views** — list and board, with filters (status, assignee, label, priority, "my issues").
- **Search** — full-text over titles and descriptions.
- **Notifications** — in-app only (assigned, mentioned, comment on subscribed issue).
- **MCP server** — OAuth, acts on behalf of a user, respects their role.

### Decisions

- **Deleting is a hard delete**, after a confirm. An issue takes its comments, labels and relations with it; its sub-issues stay and lose their parent. A comment can be deleted by its author or an admin.
- **Deleting a project deletes all its issues.** Admins only, and only after typing the project key.
- **Labels are workspace-wide and created inline** from the label picker by any user (the name is matched ignoring case, so no near-duplicates). Renaming and deleting labels is admin-only.

## Explicitly out

Custom statuses · activity history / audit log · email notifications · estimates · custom fields · cycles/sprints · roadmaps · automations · time tracking · public REST API (v1).

## Later

- Git integration (issue ID in branch/PR → link and move status)
- Attachments (R2)
- Public sign-up (needs abuse protection: Turnstile, per-workspace limits)
- Import (Linear / Jira / GitHub Issues) and workspace export
- Backups/restore and account/workspace deletion (GDPR)
