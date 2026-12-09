import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  type Issue,
  LIMIT_HELP,
  MAX_LABELS_PER_ISSUE,
  MAX_TITLE,
  type Project,
} from "../src/shared/model";
import { MAX_WORKSPACES_PER_USER, createWorkspace, upsertUser } from "../src/worker/directory";
import { TokenBucket, clientIp } from "../src/worker/limits";
import { MAX_GRANTS_PER_USER, trimGrants } from "../src/worker/oauth";
import {
  LIMITS,
  type Limits,
  ServiceError,
  type WorkspaceService,
} from "../src/worker/service/workspace-service";
import { actor, uniqueName, workspace } from "./helpers";

const from = (ip: string) =>
  clientIp(new Request("https://quollo.test", { headers: { "cf-connecting-ip": ip } }));

describe("clientIp", () => {
  it("keys IPv4 by address", () => {
    expect(from("203.0.113.7")).toBe("203.0.113.7");
  });

  it("keys IPv6 by its /64, however it is written", () => {
    const key = "2001:db8:0:1::/64";
    expect(from("2001:db8:0:1::1")).toBe(key);
    expect(from("2001:0DB8:0000:0001:ffff:1:2:3")).toBe(key);
    expect(from("2001:db8::1:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:0:1::/64");
    expect(from("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(from("::1")).toBe("0:0:0:0::/64");
    expect(from("2001:db8:0:2::1")).not.toBe(key);
  });
});

describe("TokenBucket", () => {
  it("allows a burst, then refills over time", () => {
    const bucket = new TokenBucket(3, 1, 0);
    expect([bucket.take(0), bucket.take(0), bucket.take(0), bucket.take(0)]).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(bucket.take(500)).toBe(false);
    expect(bucket.take(1000)).toBe(true);
    // Never more than the capacity, however long it idles.
    expect([1, 2, 3, 4].map(() => bucket.take(60_000))).toEqual([true, true, true, false]);
  });
});

describe("workspace limits", () => {
  it("ignores search input past its bounds", async () => {
    const { stub } = await workspace();
    const query = Array.from({ length: 10_000 }, (_, i) => `word${i}`).join(" ");
    expect((await stub.run(actor(), { op: "search", query })) as Issue[]).toEqual([]);
  });

  it("caps the workspaces one user can create", async () => {
    const user = await upsertUser(env.DIRECTORY, {
      provider: "dev",
      subject: uniqueName("creator"),
      name: "Creator",
      avatarUrl: null,
    });
    const create = () =>
      createWorkspace(env.DIRECTORY, user.id, { slug: uniqueName("cap"), name: "Cap" });
    for (let i = 0; i < MAX_WORKSPACES_PER_USER; i++) await create();
    await expect(create()).rejects.toThrow(`up to ${MAX_WORKSPACES_PER_USER} workspaces`);
  });
});

describe("workspace caps", () => {
  const admin = actor("admin", "u-admin");
  const tiny: Limits = {
    projects: 1,
    labels: 1,
    commentsPerIssue: 1,
    subIssuesPerParent: 1,
    relationsPerIssue: 1,
    subIssueDepth: 3,
    storageBytes: Number.POSITIVE_INFINITY,
    changeLogBytes: Number.POSITIVE_INFINITY,
  };
  /** The refusal as `code: message`, or null when `fn` succeeded. */
  const failure = (fn: () => unknown) => {
    try {
      fn();
      return null;
    } catch (e) {
      return e instanceof ServiceError ? `${e.code}: ${e.message}` : String(e);
    }
  };
  const start = (svc: WorkspaceService) => {
    svc.ensureMember(admin);
    const { project } = svc.createProject(admin, { key: "QUO", name: "Q" });
    const issue = (title: string, parentId: string | null = null) =>
      svc.createIssue(admin, { projectId: project.id, title, parentId }).issue;
    return { project, issue };
  };

  it("caps each kind of row, says how to ask for more, and deleting makes room", async () => {
    const { withService } = await workspace();
    const out = await withService(
      (svc) => {
        const { issue } = start(svc);
        const projects = failure(() => svc.createProject(admin, { key: "TWO", name: "T" }));
        const a = issue("a");
        const b = issue("b", a.id);
        const subIssues = failure(() => issue("c", a.id));
        const c = issue("c");
        // Setting the parent it already has isn't adding a sub-issue.
        const sameParent = failure(() => svc.updateIssue(admin, { id: b.id, parentId: a.id }));
        const reparent = failure(() => svc.updateIssue(admin, { id: c.id, parentId: a.id }));
        svc.addComment(admin, { issueId: a.id, body: "one" });
        const comments = failure(() => svc.addComment(admin, { issueId: a.id, body: "two" }));
        svc.createLabel(admin, { name: "bug" });
        const labels = failure(() => svc.createLabel(admin, { name: "feature" }));
        // An existing name is returned, not created, so it passes at the cap.
        const sameLabel = failure(() => svc.createLabel(admin, { name: "BUG" }));
        svc.addRelation(admin, { fromId: a.id, toId: c.id, type: "related" });
        const relations = failure(() =>
          svc.addRelation(admin, { fromId: b.id, toId: a.id, type: "blocks" }),
        );
        svc.deleteIssue(admin, { id: b.id });
        const afterDelete = failure(() => issue("d", a.id));
        return {
          projects,
          subIssues,
          sameParent,
          reparent,
          comments,
          labels,
          sameLabel,
          relations,
          afterDelete,
        };
      },
      { limits: tiny },
    );
    expect(out.projects).toBe(
      `limit_reached: This workspace has reached its limit of 1 projects. Delete a project to make room. ${LIMIT_HELP}`,
    );
    expect(out.subIssues).toMatch(/^limit_reached: .*1 sub-issues under QUO-1\./);
    expect(out.sameParent).toBeNull();
    expect(out.reparent).toMatch(/sub-issues under QUO-1/);
    expect(out.comments).toMatch(/1 comments on QUO-1/);
    expect(out.labels).toMatch(/1 labels/);
    expect(out.sameLabel).toBeNull();
    expect(out.relations).toMatch(/relations on QUO-1/);
    expect(out.afterDelete).toBeNull();
    for (const refusal of [out.subIssues, out.comments, out.labels, out.relations])
      expect(refusal?.endsWith(LIMIT_HELP)).toBe(true);
  });

  it("stores the parent's id when given its key", async () => {
    const { withService } = await workspace();
    const out = await withService((svc) => {
      const { project } = start(svc);
      const parent = svc.createIssue(admin, { projectId: project.id, title: "p" }).issue;
      const child = svc.createIssue(admin, {
        projectId: project.id,
        title: "c",
        parentId: parent.key,
      }).issue;
      return { parent, child };
    });
    expect(out.child.parentId).toBe(out.parent.id);
  });

  it("caps nesting depth, for new issues and for moved subtrees", async () => {
    const { withService } = await workspace();
    const out = await withService(
      (svc) => {
        const { issue } = start(svc);
        const l1 = issue("l1");
        const l2 = issue("l2", l1.id);
        const l3 = issue("l3", l2.id);
        const tooDeep = failure(() => issue("l4", l3.id));
        // A two-level subtree fits under level 1 but not under level 2.
        const top = issue("top");
        issue("under top", top.id);
        const moveShallow = failure(() => svc.updateIssue(admin, { id: top.id, parentId: l1.id }));
        const other = issue("other");
        issue("under other", other.id);
        const moveDeep = failure(() => svc.updateIssue(admin, { id: other.id, parentId: l2.id }));
        const cycle = failure(() => svc.updateIssue(admin, { id: l1.id, parentId: l3.id }));
        return { tooDeep, moveShallow, moveDeep, cycle };
      },
      { limits: { ...tiny, subIssuesPerParent: 100 } },
    );
    expect(out.tooDeep).toBe(
      `limit_reached: Sub-issues can nest at most 3 levels deep. ${LIMIT_HELP}`,
    );
    expect(out.moveShallow).toBeNull();
    expect(out.moveDeep).toMatch(/at most 3 levels/);
    expect(out.cycle).toMatch(/own ancestor/);
  });

  it("refuses growing writes once storage is full, but still allows triage and deletes", async () => {
    const { withService } = await workspace();
    let bytes = 0;
    const out = await withService(
      (svc) => {
        const { project } = start(svc);
        const { issue } = svc.createIssue(admin, {
          projectId: project.id,
          title: "a",
          description: "long text",
        });
        bytes = 2_000;
        const create = failure(() => svc.createIssue(admin, { projectId: project.id, title: "b" }));
        const comment = failure(() => svc.addComment(admin, { issueId: issue.id, body: "hi" }));
        const longer = failure(() =>
          svc.updateIssue(admin, { id: issue.id, description: "even longer text" }),
        );
        const status = failure(() => svc.updateIssue(admin, { id: issue.id, status: "done" }));
        const shorter = failure(() =>
          svc.updateIssue(admin, { id: issue.id, description: "short" }),
        );
        const del = failure(() => svc.deleteIssue(admin, { id: issue.id }));
        return { create, comment, longer, status, shorter, del };
      },
      { limits: { ...LIMITS, storageBytes: 1_000 }, storageBytes: () => bytes },
    );
    expect(out.create).toBe(
      `limit_reached: This workspace is full (0 MB). Delete issues or comments to make room. ${LIMIT_HELP}`,
    );
    expect(out.comment).toMatch(/is full/);
    expect(out.longer).toMatch(/is full/);
    expect(out.status).toBeNull();
    expect(out.shorter).toBeNull();
    expect(out.del).toBeNull();
  });

  it("keeps the change log within its size, dropping the oldest entries", async () => {
    const { withService } = await workspace();
    const out = await withService(
      (svc) => {
        const { issue } = start(svc);
        const a = issue("a");
        const first = svc.version();
        const versions: number[] = [];
        for (let i = 0; i < 40; i++) {
          svc.updateIssue(admin, { id: a.id, description: `${i}`.padEnd(1_000, "x") });
          versions.push(svc.version());
        }
        // Everything the log still holds: catch up from just before its oldest entry.
        let since = first;
        while (svc.changesSince(since) === null) since++;
        const kept = svc.changesSince(since)!;
        return {
          first,
          versions,
          behind: svc.changesSince(first),
          keptBytes: kept.reduce((n, c) => n + JSON.stringify(c.row).length, 0),
          keptLast: kept.at(-1)?.version,
        };
      },
      { limits: { ...LIMITS, changeLogBytes: 10_000 } },
    );
    // Versions keep counting even though old entries are gone.
    expect(out.versions).toEqual(out.versions.map((_, i) => out.first + i + 1));
    expect(out.behind).toBeNull();
    expect(out.keptBytes).toBeLessThanOrEqual(10_000);
    expect(out.keptLast).toBe(out.versions.at(-1));
  });

  it("reaches clients as a limit_reached error, and rejects oversized fields", async () => {
    const { stub } = await workspace();
    const run = (op: string, input: unknown) =>
      stub.run(admin, { op, input } as Parameters<typeof stub.run>[1]) as Promise<
        Record<string, unknown> & { error?: { code: string; message: string } }
      >;
    const { project } = (await run("createProject", { key: "QUO", name: "Q" })) as unknown as {
      project: Project;
    };
    const { issue } = (await run("createIssue", {
      projectId: project.id,
      title: "t",
    })) as unknown as {
      issue: Issue;
    };
    for (let i = 0; i < LIMITS.commentsPerIssue; i++)
      expect((await run("addComment", { issueId: issue.id, body: `${i}` })).error).toBeUndefined();
    const over = await run("addComment", { issueId: issue.id, body: "one too many" });
    expect(over.error?.code).toBe("limit_reached");
    expect(over.error?.message.endsWith(LIMIT_HELP)).toBe(true);

    const title = await run("createIssue", {
      projectId: project.id,
      title: "x".repeat(MAX_TITLE + 1),
    });
    expect(title.error?.code).toBe("invalid");
    const labels = await run("createIssue", {
      projectId: project.id,
      title: "t",
      labelIds: Array.from({ length: MAX_LABELS_PER_ISSUE + 1 }, (_, i) => `l${i}`),
    });
    expect(labels.error?.code).toBe("invalid");
  });
});

describe("MCP grants", () => {
  it("revokes the oldest grants past the cap", async () => {
    const grants = Array.from({ length: MAX_GRANTS_PER_USER + 2 }, (_, i) => ({
      id: `g${i}`,
      createdAt: 1000 - i,
    }));
    const revoked: string[] = [];
    const oauth = {
      listUserGrants: async () => ({ items: grants }),
      revokeGrant: async (id: string) => void revoked.push(id),
    } as unknown as Parameters<typeof trimGrants>[0];
    await trimGrants(oauth, "u");
    // 22 held, 20 kept: the two oldest (largest i) go.
    expect(revoked.toSorted()).toEqual(["g20", "g21"]);
    revoked.length = 0;
    grants.length = MAX_GRANTS_PER_USER;
    await trimGrants(oauth, "u");
    expect(revoked).toEqual([]);
  });
});
