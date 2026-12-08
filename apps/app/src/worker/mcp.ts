import {
  McpServer,
  type CallToolResult,
  type StandardSchemaWithJSON,
  type ToolCallback,
} from "@modelcontextprotocol/server";
import { getAgentByName } from "agents";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  PRIORITIES,
  STATUSES,
  type Issue,
  type Label,
  type Member,
  type RelationType,
} from "../shared/model";
import { listMemberships, resolveActor } from "./directory";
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

const relationArgs = {
  workspace: workspaceArg,
  issue: z.string().describe("Issue key (QUO-12) or id"),
  type: z
    .enum(["blocks", "blocked_by", "related", "duplicate_of"])
    .describe("How `issue` relates to `other`"),
  other: z.string().describe("The other issue's key or id"),
};

class ToolError extends Error {}

/**
 * Builds the MCP server for one request, bound to the authenticated user.
 * Every tool goes through the workspace Durable Object, so changes broadcast live to open UIs.
 */
function createServer(env: Env, userId: string) {
  const server = new McpServer({ name: "quolo", version: "0.1.0" });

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
      run: <T>(op: WorkspaceOp) => stub.run(actor, op) as Promise<T>,
    };
  }

  async function resolveAssignee(
    run: <T>(op: WorkspaceOp) => Promise<T>,
    me: string,
    value: string | null | undefined,
  ): Promise<string | null | undefined> {
    if (value === undefined || value === null) return value;
    if (value.toLowerCase() === "me") return me;
    const members = await run<Member[]>({ op: "listMembers" });
    const match =
      members.find((m) => m.id === value) ??
      members.find((m) => m.name.toLowerCase() === value.toLowerCase());
    if (!match)
      throw new ToolError(
        `No member "${value}". Members: ${members.map((m) => m.name).join(", ")}`,
      );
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

  const tool = <S extends z.ZodObject>(
    name: string,
    description: string,
    inputSchema: S,
    fn: (args: z.infer<S>) => Promise<unknown>,
  ) =>
    server.registerTool<StandardSchemaWithJSON, S>(name, { description, inputSchema }, (async (
      args: z.infer<S>,
    ): Promise<CallToolResult> => {
      try {
        const result = await fn(args);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (e) {
        return { isError: true, content: [{ type: "text", text: (e as Error).message }] };
      }
    }) as unknown as ToolCallback<S>);

  tool(
    "list_projects",
    "List projects (key, name), members and labels of a workspace.",
    z.object({ workspace: workspaceArg }),
    async (a) => {
      const { run } = await workspace(a.workspace);
      const [projects, members, labels] = await Promise.all([
        run({ op: "listProjects" }),
        run({ op: "listMembers" }),
        run({ op: "listLabels" }),
      ]);
      return { projects, members, labels };
    },
  );

  tool(
    "search_issues",
    "Find issues by full-text query and/or filters. Returns issues with keys like QUO-12.",
    z.object({
      workspace: workspaceArg,
      query: z.string().optional().describe("Words to match in title or description"),
      status: z.enum(STATUSES).optional(),
      assignee: assigneeArg,
      project: z.string().optional().describe("Project key, e.g. QUO"),
      limit: z.number().int().min(1).max(200).default(50),
    }),
    async (a) => {
      const { run, actor } = await workspace(a.workspace);
      const assignee = await resolveAssignee(run, actor.userId, a.assignee);
      let issues = a.query
        ? await run<Issue[]>({ op: "search", query: a.query, limit: 200 })
        : await run<Issue[]>({ op: "listIssues" });
      if (a.status) issues = issues.filter((i) => i.status === a.status);
      if (assignee !== undefined) issues = issues.filter((i) => i.assigneeId === assignee);
      if (a.project)
        issues = issues.filter((i) => i.key.startsWith(`${a.project!.toUpperCase()}-`));
      return issues.slice(0, a.limit).map(({ description, ...rest }) => ({
        ...rest,
        description: description.length > 300 ? `${description.slice(0, 300)}…` : description,
      }));
    },
  );

  tool(
    "get_issue",
    "Get one issue with its labels, relations, comments and sub-issues.",
    z.object({ workspace: workspaceArg, issue: z.string().describe("Issue key (QUO-12) or id") }),
    async (a) => (await workspace(a.workspace)).run({ op: "getIssue", idOrKey: a.issue }),
  );

  tool(
    "save_issue",
    "Create an issue (omit `issue`, pass `project` and `title`) or update one (pass `issue`, and only the fields to change).",
    z.object({
      workspace: workspaceArg,
      issue: z.string().optional().describe("Key or id of the issue to update; omit to create"),
      project: z.string().optional().describe("Project key, required when creating"),
      title: z.string().optional(),
      description: z.string().optional().describe("Markdown"),
      status: z.enum(STATUSES).optional(),
      priority: z
        .union(PRIORITIES.map((p) => z.literal(p)))
        .optional()
        .describe("0 none, 1 urgent, 2 high, 3 medium, 4 low"),
      assignee: assigneeArg,
      parent: z.string().nullable().optional().describe("Parent issue key or id, or null to clear"),
      dueDate: z.iso.date().nullable().optional().describe("YYYY-MM-DD, or null to clear"),
      labels: z
        .array(z.string())
        .optional()
        .describe("Label names; replaces the issue's labels. Missing labels are created."),
    }),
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
      if (a.issue) {
        const { issue } = await run<{ issue: Issue }>({ op: "getIssue", idOrKey: a.issue });
        return run({ op: "updateIssue", input: { id: issue.id, ...fields } });
      }
      if (!a.project || !a.title)
        throw new ToolError("Creating an issue needs `project` and `title`");
      const projects = await run<{ id: string; key: string }[]>({ op: "listProjects" });
      const project = projects.find((p) => p.key === a.project!.toUpperCase());
      if (!project)
        throw new ToolError(
          `No project "${a.project}". Projects: ${projects.map((p) => p.key).join(", ")}`,
        );
      return run({ op: "createIssue", input: { projectId: project.id, ...fields } });
    },
  );

  tool(
    "add_comment",
    "Add a markdown comment to an issue.",
    z.object({
      workspace: workspaceArg,
      issue: z.string().describe("Issue key or id"),
      body: z.string(),
    }),
    async (a) => {
      const { run } = await workspace(a.workspace);
      const { issue } = await run<{ issue: Issue }>({ op: "getIssue", idOrKey: a.issue });
      return run({ op: "addComment", input: { issueId: issue.id, body: a.body } });
    },
  );

  tool(
    "delete_issue",
    "Permanently delete an issue with its comments, labels and relations. Sub-issues are kept and lose their parent.",
    z.object({ workspace: workspaceArg, issue: z.string().describe("Issue key or id") }),
    async (a) => {
      const { run } = await workspace(a.workspace);
      const { issue } = await run<{ issue: Issue }>({ op: "getIssue", idOrKey: a.issue });
      await run({ op: "deleteIssue", input: { id: issue.id } });
      return { deleted: issue.key };
    },
  );

  tool(
    "add_relation",
    "Relate two issues, e.g. QUO-1 blocks QUO-2.",
    z.object(relationArgs),
    async (a) => {
      const { run } = await workspace(a.workspace);
      await run({ op: "addRelation", input: await relationInput(run, a) });
      return { ok: true, relation: `${a.issue} ${a.type} ${a.other}` };
    },
  );

  tool(
    "remove_relation",
    "Remove a relation between two issues.",
    z.object(relationArgs),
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
      return { ok: true };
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
