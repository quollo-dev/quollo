import { McpServer, type CallToolResult, type ToolCallback } from "@modelcontextprotocol/server";
import { getAgentByName } from "agents";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  IMPORT_LABEL,
  MAX_COMMENT,
  MAX_DESCRIPTION,
  MAX_IMPORT_BATCH,
  MAX_LABELS_PER_ISSUE,
  MAX_TITLE,
  PRIORITIES,
  STATUSES,
  deriveProjectKey,
  importIssuesInput,
  type Comment,
  type ImportedIssue,
  type Issue,
  type Label,
  type Member,
  type Project,
  type RelationType,
} from "../shared/model";
import { listMemberships, resolveActor } from "./directory";
import {
  type IssueDetailRow,
  Views,
  commentSchema,
  issueDetailSchema,
  issueSummarySchema,
  searchResultSchema,
} from "./mcp-views";
import { type IssuePage, MAX_QUERY_LENGTH } from "./service/workspace-service";
import type { WorkspaceOp } from "./workspace";

const workspaceArg = z
  .string()
  .optional()
  .describe("Workspace slug. Optional when you belong to exactly one workspace.");
const assigneeArg = z
  .string()
  .nullable()
  .optional()
  .describe('Assignee: "me", a member name, a user id, or null to unassign.');

const issueArg = z.string().describe("Issue key, e.g. QUO-12");

const relationArgs = {
  workspace: workspaceArg,
  issue: z.string().describe("Issue key (QUO-12) or id"),
  type: z
    .enum(["blocks", "blocked_by", "related", "duplicate_of"])
    .describe("How `issue` relates to `other`"),
  other: z.string().describe("The other issue's key or id"),
};

class ToolError extends Error {}

/** `WorkspaceAgent.run`'s answer for an expected failure (forbidden, not found, invalid…). */
const isServiceFailure = (v: unknown): v is { error: { message: string } } =>
  typeof v === "object" &&
  v !== null &&
  "error" in v &&
  typeof (v as { error: { message?: unknown } }).error?.message === "string";

async function resolveAssignee(
  run: <T>(op: WorkspaceOp) => Promise<T>,
  me: string,
  value: string | null | undefined,
  /** Also find people who left: they keep their issues, but can't be given more. */
  includeRemoved = false,
): Promise<string | null | undefined> {
  if (value === undefined || value === null) return value;
  if (value.toLowerCase() === "me") return me;
  const all = await run<Member[]>({ op: "listMembers" });
  const members = all.filter((m) => !m.removed);
  // Current members first, for a name shared with someone who left.
  const candidates = includeRemoved ? [...members, ...all.filter((m) => m.removed)] : members;
  const match =
    candidates.find((m) => m.id === value) ??
    candidates.find((m) => m.name.toLowerCase() === value.toLowerCase());
  if (!match)
    throw new ToolError(`No member "${value}". Members: ${members.map((m) => m.name).join(", ")}`);
  return match.id;
}

async function resolveLabels(run: <T>(op: WorkspaceOp) => Promise<T>, names: string[]) {
  const ids: string[] = [];
  for (const name of names) {
    const { label } = await run<{ label: Label }>({ op: "createLabel", input: { name } });
    ids.push(label.id);
  }
  return ids;
}

async function requireProject(run: <T>(op: WorkspaceOp) => Promise<T>, key: string) {
  const projects = await run<Project[]>({ op: "listProjects" });
  const project = projects.find((p) => p.key === key.toUpperCase());
  if (!project)
    throw new ToolError(`No project "${key}". Projects: ${projects.map((p) => p.key).join(", ")}`);
  return project;
}

/** The workspace's single project, for creates that name none. */
async function onlyProject(run: <T>(op: WorkspaceOp) => Promise<T>) {
  const projects = await run<Project[]>({ op: "listProjects" });
  if (projects.length === 1) return projects[0]!;
  throw new ToolError(
    projects.length === 0
      ? "No projects yet: create one with create_project"
      : `Pass "project". Projects: ${projects.map((p) => p.key).join(", ")}`,
  );
}

/** Name lookups for turning `issues` (and comments) into views. */
async function viewsFor(run: <T>(op: WorkspaceOp) => Promise<T>, issues: Issue[]) {
  const parentIds = [...new Set(issues.flatMap((i) => (i.parentId ? [i.parentId] : [])))];
  const [members, labels, keys] = await Promise.all([
    run<Member[]>({ op: "listMembers" }),
    run<Label[]>({ op: "listLabels" }),
    run<Record<string, string>>({ op: "issueKeys", ids: parentIds }),
  ]);
  return new Views(members, labels, keys);
}

/** Maps a relation phrased from `issue`'s side onto the stored direction. */
async function relationInput(
  run: <T>(op: WorkspaceOp) => Promise<T>,
  a: { issue: string; type: "blocks" | "blocked_by" | "related" | "duplicate_of"; other: string },
) {
  const [{ issue }, { issue: other }] = await Promise.all([
    run<{ issue: Issue }>({ op: "getIssue", idOrKey: a.issue }),
    run<{ issue: Issue }>({ op: "getIssue", idOrKey: a.other }),
  ]);
  const type: RelationType =
    a.type === "duplicate_of" ? "duplicate" : a.type === "blocked_by" ? "blocks" : a.type;
  return a.type === "blocked_by"
    ? { fromId: other.id, toId: issue.id, type }
    : { fromId: issue.id, toId: other.id, type };
}

/** Server-level guidance, sent once to the client (MCP `instructions`). */
const INSTRUCTIONS = `quollo is an issue tracker. Issues have keys like QUO-12 (project key + number); every tool accepts keys, member names and label names, never needs ids.
Pass "workspace" (a slug) unless you belong to exactly one workspace. Start with list_projects to see projects, members and labels; every issue belongs to a project (admins create them with create_project).
Assignee "me" is you. Priority: 0 none, 1 urgent, 2 high, 3 medium, 4 low. Statuses: ${STATUSES.join(", ")}.`;

/** Paging cursor: an offset, opaque to agents. */
const cursorArg = z
  .string()
  .regex(/^\d{1,9}$/, "Pass nextCursor from a previous call")
  .optional()
  .describe("nextCursor from a previous call, to get the next page");
const nextCursor = (offset: number, returned: number, total: number) =>
  offset + returned < total ? String(offset + returned) : undefined;
const pageSchema = { total: z.number().int(), nextCursor: z.string().optional() };

const projectListSchema = z.object({
  projects: z.array(z.object({ key: z.string(), name: z.string() })),
  members: z.array(z.object({ name: z.string() })),
  labels: z.array(z.object({ name: z.string(), color: z.string() })),
});

type Annotations = { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
const READ: Annotations = { readOnlyHint: true };
const ADD: Annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };

/**
 * Builds the MCP server for one request, bound to the authenticated user.
 * Every tool goes through the workspace Durable Object, so changes broadcast live to open UIs.
 */
function createServer(env: Env, userId: string) {
  const server = new McpServer(
    { name: "quollo", version: "0.1.0" },
    {
      instructions: INSTRUCTIONS,
      // The tool list is the same for every user and only changes on deploy.
      cacheHints: { "tools/list": { ttlMs: 60 * 60 * 1000, cacheScope: "public" } },
    },
  );

  async function workspace(slug: string | undefined) {
    const all = await listMemberships(env.DIRECTORY, userId);
    const ws = slug ? all.find((m) => m.slug === slug) : all.length === 1 ? all[0] : undefined;
    if (!ws) {
      const names = all.map((m) => m.slug).join(", ") || "none";
      throw new ToolError(
        slug
          ? `No workspace "${slug}". Your workspaces: ${names}`
          : `Pass "workspace". Your workspaces: ${names}`,
      );
    }
    const actor = await resolveActor(env.DIRECTORY, userId, ws.workspaceId);
    if (!actor) throw new ToolError("You are not a member of that workspace");
    const stub = await getAgentByName(env.Workspace, ws.workspaceId);
    return {
      actor,
      run: async <T>(op: WorkspaceOp): Promise<T> => {
        // The RPC stub types `run` loosely; the call is a promise at runtime.
        const result: unknown = await Promise.resolve(stub.run(actor, op));
        if (isServiceFailure(result)) throw new ToolError(result.error.message);
        return result as T;
      },
    };
  }

  const tool = <I extends z.ZodObject, O extends z.ZodObject>(
    name: string,
    config: {
      title: string;
      description: string;
      input: I;
      output: O;
      annotations: Annotations;
    },
    fn: (args: z.infer<I>) => Promise<z.infer<O>>,
  ) =>
    server.registerTool<O, I>(
      name,
      {
        title: config.title,
        description: config.description,
        inputSchema: config.input,
        outputSchema: config.output,
        // Every tool only touches this workspace's own data.
        annotations: { title: config.title, ...config.annotations, openWorldHint: false },
      },
      (async (args: z.infer<I>): Promise<CallToolResult> => {
        try {
          const result = await fn(args);
          return {
            // The text copy is for clients that predate structuredContent.
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
          };
        } catch (e) {
          // Our own errors are meant for the agent; anything else may carry internals.
          if (!(e instanceof ToolError)) console.error(`MCP tool ${name} failed`, e);
          const text = e instanceof ToolError ? e.message : "Internal error";
          return { isError: true, content: [{ type: "text", text }] };
        }
      }) as unknown as ToolCallback<I>,
    );

  tool(
    "list_projects",
    {
      title: "List projects",
      description: "List the projects (key, name), members and labels of a workspace.",
      input: z.object({ workspace: workspaceArg }),
      output: projectListSchema,
      annotations: READ,
    },
    async (a) => {
      const { run } = await workspace(a.workspace);
      const [projects, members, labels] = await Promise.all([
        run<Project[]>({ op: "listProjects" }),
        run<Member[]>({ op: "listMembers" }),
        run<Label[]>({ op: "listLabels" }),
      ]);
      return {
        projects: projects.map((p) => ({ key: p.key, name: p.name })),
        members: members.filter((m) => !m.removed).map((m) => ({ name: m.name })),
        labels: labels.map((l) => ({ name: l.name, color: l.color })),
      };
    },
  );

  tool(
    "create_project",
    {
      title: "Create project",
      description:
        "Create a project (admins only). Its key prefixes its issues' keys (QUO → QUO-1); " +
        "omit `key` to derive one from the name.",
      input: z.object({
        workspace: workspaceArg,
        name: z.string().trim().min(1).max(100),
        key: z
          .string()
          .optional()
          .describe("2–10 uppercase letters/digits, starting with a letter, e.g. QUO"),
        backlog: z
          .boolean()
          .optional()
          .describe("Whether new issues start in backlog (default) rather than todo"),
      }),
      output: z.object({ project: z.object({ key: z.string(), name: z.string() }) }),
      annotations: ADD,
    },
    async (a) => {
      const { run } = await workspace(a.workspace);
      const { project } = await run<{ project: Project }>({
        op: "createProject",
        input: {
          name: a.name,
          key: a.key?.trim().toUpperCase() || deriveProjectKey(a.name),
          backlogEnabled: a.backlog,
        },
      });
      return { project: { key: project.key, name: project.name } };
    },
  );

  tool(
    "search_issues",
    {
      title: "Search issues",
      description:
        "Find issues by full-text query and/or filters; best match first, or most recently updated " +
        "first without a query. `total` counts every match up to 1000 (`totalCapped` means 1000+): " +
        "if it is much larger than what came back, narrow the filters rather than paging through " +
        "everything.",
      input: z.object({
        workspace: workspaceArg,
        query: z
          .string()
          .max(MAX_QUERY_LENGTH)
          .optional()
          .describe("Words to match in title or description"),
        status: z.enum(STATUSES).optional(),
        assignee: assigneeArg,
        project: z.string().optional().describe("Project key, e.g. QUO"),
        limit: z.number().int().min(1).max(200).default(50),
        cursor: cursorArg,
      }),
      output: z.object({
        issues: z.array(searchResultSchema),
        ...pageSchema,
        totalCapped: z.boolean(),
      }),
      annotations: READ,
    },
    async (a) => {
      const { run, actor } = await workspace(a.workspace);
      const assigneeId = await resolveAssignee(run, actor.userId, a.assignee, true);
      const projectId = a.project ? (await requireProject(run, a.project)).id : undefined;
      const offset = Number(a.cursor ?? 0);
      const { issues, total, totalCapped, hasMore } = await run<IssuePage>({
        op: "findIssues",
        filter: {
          query: a.query?.trim() || undefined,
          status: a.status,
          assigneeId,
          projectId,
          limit: a.limit,
          offset,
        },
      });
      const views = await viewsFor(run, issues);
      return {
        issues: issues.map((i) => views.searchResult(i)),
        total,
        totalCapped,
        nextCursor: hasMore ? String(offset + issues.length) : undefined,
      };
    },
  );

  tool(
    "get_issue",
    {
      title: "Get issue",
      description:
        "Get one issue with its full description, relations, sub-issues and its 20 newest " +
        "comments. `commentCount` is the total: use list_comments for older ones.",
      input: z.object({ workspace: workspaceArg, issue: issueArg }),
      output: issueDetailSchema,
      annotations: READ,
    },
    async (a) => {
      const { run } = await workspace(a.workspace);
      const row = await run<IssueDetailRow>({ op: "getIssue", idOrKey: a.issue });
      const views = await viewsFor(run, [row.issue, ...row.subIssues]);
      return views.detail(row);
    },
  );

  tool(
    "list_comments",
    {
      title: "List comments",
      description: "Page through an issue's comments, newest first.",
      input: z.object({
        workspace: workspaceArg,
        issue: issueArg,
        limit: z.number().int().min(1).max(200).default(50),
        cursor: cursorArg,
      }),
      output: z.object({ comments: z.array(commentSchema), ...pageSchema }),
      annotations: READ,
    },
    async (a) => {
      const { run } = await workspace(a.workspace);
      const offset = Number(a.cursor ?? 0);
      const { comments, total } = await run<{ comments: Comment[]; total: number }>({
        op: "listComments",
        idOrKey: a.issue,
        limit: a.limit,
        offset,
      });
      const views = await viewsFor(run, []);
      return {
        comments: comments.map((c) => views.comment(c)),
        total,
        nextCursor: nextCursor(offset, comments.length, total),
      };
    },
  );

  tool(
    "save_issue",
    {
      title: "Create or update issue",
      description:
        "Create an issue (omit `issue`, pass `title`, and `project` unless the workspace has only " +
        "one) or update one (pass `issue`, and only the fields to change).",
      input: z.object({
        workspace: workspaceArg,
        issue: z.string().optional().describe("Key of the issue to update; omit to create"),
        project: z
          .string()
          .optional()
          .describe("Project key; needed when creating, unless the workspace has only one project"),
        title: z.string().trim().max(MAX_TITLE).optional(),
        description: z.string().max(MAX_DESCRIPTION).optional().describe("Markdown"),
        status: z.enum(STATUSES).optional(),
        priority: z
          .union(PRIORITIES.map((p) => z.literal(p)))
          .optional()
          .describe("0 none, 1 urgent, 2 high, 3 medium, 4 low"),
        assignee: assigneeArg,
        parent: z.string().nullable().optional().describe("Parent issue key, or null to clear"),
        dueDate: z.iso.date().nullable().optional().describe("YYYY-MM-DD, or null to clear"),
        labels: z
          .array(z.string())
          .max(MAX_LABELS_PER_ISSUE)
          .optional()
          .describe("Label names; replaces the issue's labels. Missing labels are created."),
      }),
      output: z.object({ issue: issueSummarySchema }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async (a) => {
      const { run, actor } = await workspace(a.workspace);
      const assigneeId = await resolveAssignee(run, actor.userId, a.assignee);
      const parentId =
        a.parent == null
          ? a.parent
          : (await run<{ issue: Issue }>({ op: "getIssue", idOrKey: a.parent })).issue.id;
      const fields = {
        title: a.title,
        description: a.description,
        status: a.status,
        priority: a.priority,
        assigneeId,
        parentId,
        dueDate: a.dueDate,
        labelIds: a.labels && (await resolveLabels(run, a.labels)),
      };
      let saved: Issue;
      if (a.issue) {
        const { issue } = await run<{ issue: Issue }>({ op: "getIssue", idOrKey: a.issue });
        ({ issue: saved } = await run<{ issue: Issue }>({
          op: "updateIssue",
          input: { id: issue.id, ...fields },
        }));
      } else {
        if (!a.title) throw new ToolError("Creating an issue needs a `title`");
        const project = a.project ? await requireProject(run, a.project) : await onlyProject(run);
        ({ issue: saved } = await run<{ issue: Issue }>({
          op: "createIssue",
          input: { projectId: project.id, ...fields },
        }));
      }
      return { issue: (await viewsFor(run, [saved])).summary(saved) };
    },
  );

  tool(
    "add_comment",
    {
      title: "Add comment",
      description: "Add a markdown comment to an issue.",
      input: z.object({
        workspace: workspaceArg,
        issue: issueArg,
        body: z.string().max(MAX_COMMENT),
      }),
      output: z.object({ issue: z.string(), comment: commentSchema }),
      annotations: ADD,
    },
    async (a) => {
      const { run } = await workspace(a.workspace);
      const { issue } = await run<{ issue: Issue }>({ op: "getIssue", idOrKey: a.issue });
      const { comment } = await run<{ comment: Comment }>({
        op: "addComment",
        input: { issueId: issue.id, body: a.body },
      });
      return { issue: issue.key, comment: (await viewsFor(run, [])).comment(comment) };
    },
  );

  tool(
    "delete_issue",
    {
      title: "Delete issue",
      description:
        "Permanently delete an issue with its comments, labels and relations. Sub-issues are kept " +
        "and lose their parent.",
      input: z.object({ workspace: workspaceArg, issue: issueArg }),
      output: z.object({ deleted: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async (a) => {
      const { run } = await workspace(a.workspace);
      const { issue } = await run<{ issue: Issue }>({ op: "getIssue", idOrKey: a.issue });
      await run({ op: "deleteIssue", input: { id: issue.id } });
      return { deleted: issue.key };
    },
  );

  const relationOutput = z.object({ relation: z.string() });

  tool(
    "add_relation",
    {
      title: "Relate issues",
      description: "Relate two issues, e.g. QUO-1 blocks QUO-2.",
      input: z.object(relationArgs),
      output: relationOutput,
      annotations: ADD,
    },
    async (a) => {
      const { run } = await workspace(a.workspace);
      await run({ op: "addRelation", input: await relationInput(run, a) });
      return { relation: `${a.issue} ${a.type} ${a.other}` };
    },
  );

  tool(
    "remove_relation",
    {
      title: "Remove relation",
      description: "Remove a relation between two issues.",
      input: z.object(relationArgs),
      output: relationOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async (a) => {
      const { run } = await workspace(a.workspace);
      const input = await relationInput(run, a);
      try {
        await run({ op: "removeRelation", input });
      } catch (e) {
        // "related" is symmetric: it may be stored the other way round.
        if (input.type !== "related") throw e;
        await run({
          op: "removeRelation",
          input: { fromId: input.toId, toId: input.fromId, type: input.type },
        });
      }
      return { relation: `removed: ${a.issue} ${a.type} ${a.other}` };
    },
  );

  tool(
    "import_issues",
    {
      title: "Import issues",
      description:
        `Import up to ${MAX_IMPORT_BATCH} issues from another tracker (Linear, Jira…) into a ` +
        "project in one call (admins only). Each issue has a `ref`, its key in the source " +
        "(KIL-12). Importing the same ref again updates that issue, replacing every field with " +
        "what the call sends, so re-running a batch is safe. A batch is all-or-nothing: one " +
        "invalid issue (a sub-issue limit, a ref imported into another project) saves none. `parent` and `relations` name other issues by ref, from this batch or an earlier " +
        "one; refs not imported yet come back in `unresolved`: re-run that batch once they are. " +
        "Comments keep their original author's name and date. While a project holds only " +
        "imported issues, each keeps its source number (KIL-12 → HOD-12), so import every batch " +
        `before adding issues by hand. Every imported issue gets the "${IMPORT_LABEL}" label. ` +
        "Requests are capped at 1 MB: send smaller batches when descriptions are long.",
      input: z.object({ workspace: workspaceArg, ...importIssuesInput.shape }),
      output: z.object({
        issues: z.array(
          z.object({
            ref: z.string(),
            key: z.string(),
            created: z.boolean().describe("false when an earlier import's issue was updated"),
          }),
        ),
        unresolved: z.array(z.string()),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ workspace: slug, ...input }) => {
      const { run } = await workspace(slug);
      return run<{ issues: ImportedIssue[]; unresolved: string[] }>({
        op: "importIssues",
        input,
      });
    },
  );

  return server;
}

/**
 * Serve MCP for an already-authenticated user. Scaffold auth is a dev bearer token;
 * the OAuth resource server (workers-oauth-provider) replaces it in the next milestone.
 */
export function handleMcp(request: Request, env: Env, ctx: ExecutionContext, userId: string) {
  return createMcpHandler(() => createServer(env, userId))(request, env, ctx);
}
