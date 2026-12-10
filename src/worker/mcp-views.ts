import { z } from "zod";
import { STATUSES, type Comment, type Issue, type Label, type Member } from "../shared/model";

/**
 * What MCP tools return: names and keys instead of ids, so an agent can read and act on a result
 * without extra lookups (every tool accepts keys and names). Zod schemas double as outputSchema.
 */

const iso = (ms: number) => new Date(ms).toISOString();

/** How much of a description search results include. */
export const DESCRIPTION_PREVIEW = 300;

export const issueSummarySchema = z.object({
  key: z.string().describe("e.g. QUO-12"),
  title: z.string(),
  status: z.enum(STATUSES),
  priority: z.number().int().describe("0 none, 1 urgent, 2 high, 3 medium, 4 low"),
  assignee: z.string().nullable().describe("Member name"),
  labels: z.array(z.string()),
  parent: z.string().nullable().describe("Parent issue key"),
  dueDate: z.string().nullable(),
  updatedAt: z.string(),
});
export type IssueSummary = z.infer<typeof issueSummarySchema>;

export const searchResultSchema = issueSummarySchema.extend({
  description: z.string().describe(`First ${DESCRIPTION_PREVIEW} characters; get_issue has it all`),
});

export const commentSchema = z.object({
  author: z.string(),
  body: z.string(),
  createdAt: z.string(),
});

export const relationViewSchema = z.object({
  type: z.enum(["blocks", "blocked_by", "related", "duplicate_of", "duplicated_by"]),
  issue: z.object({ key: z.string(), title: z.string(), status: z.enum(STATUSES) }),
});

export const issueDetailSchema = issueSummarySchema.extend({
  description: z.string(),
  project: z.string().describe("Project key"),
  createdBy: z.string(),
  createdAt: z.string(),
  relations: z.array(relationViewSchema),
  subIssues: z.array(issueSummarySchema),
  comments: z.array(commentSchema).describe("Newest first"),
  commentCount: z.number().int().describe("All comments; list_comments pages through older ones"),
});

/** Turns rows into views. Built per call from the workspace's members, labels and issue keys. */
export class Views {
  readonly #members: Map<string, string>;
  readonly #labels: Map<string, string>;

  constructor(
    members: Member[],
    labels: Label[],
    private readonly issueKeys: Record<string, string>,
  ) {
    this.#members = new Map(members.map((m) => [m.id, m.name]));
    this.#labels = new Map(labels.map((l) => [l.id, l.name]));
  }

  /** Falls back to the id for someone who never joined, so nothing is silently dropped. */
  member(id: string): string {
    return this.#members.get(id) ?? id;
  }

  summary(i: Issue): IssueSummary {
    return {
      key: i.key,
      title: i.title,
      status: i.status,
      priority: i.priority,
      assignee: i.assigneeId === null ? null : this.member(i.assigneeId),
      labels: i.labelIds.flatMap((id) => this.#labels.get(id) ?? []),
      parent: i.parentId === null ? null : (this.issueKeys[i.parentId] ?? i.parentId),
      dueDate: i.dueDate,
      updatedAt: iso(i.updatedAt),
    };
  }

  searchResult(i: Issue): z.infer<typeof searchResultSchema> {
    const d = i.description;
    return {
      ...this.summary(i),
      description: d.length > DESCRIPTION_PREVIEW ? `${d.slice(0, DESCRIPTION_PREVIEW)}…` : d,
    };
  }

  comment(c: Comment): z.infer<typeof commentSchema> {
    return {
      author: c.authorName ?? this.member(c.authorId),
      body: c.body,
      createdAt: iso(c.createdAt),
    };
  }

  detail(d: IssueDetailRow): z.infer<typeof issueDetailSchema> {
    const { issue } = d;
    return {
      ...this.summary(issue),
      description: issue.description,
      project: issue.key.slice(0, issue.key.lastIndexOf("-")),
      createdBy: this.member(issue.createdBy),
      createdAt: iso(issue.createdAt),
      relations: d.relations,
      subIssues: d.subIssues.map((s) => this.summary(s)),
      comments: d.comments.map((c) => this.comment(c)),
      commentCount: d.commentCount,
    };
  }
}

/** What the workspace's `getIssue` operation returns. */
export type IssueDetailRow = {
  issue: Issue;
  labels: Label[];
  relations: z.infer<typeof relationViewSchema>[];
  subIssues: Issue[];
  comments: Comment[];
  commentCount: number;
};
