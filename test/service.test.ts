import { describe, expect, it } from "vitest";
import {
  type Actor,
  type Comment,
  type Issue,
  type Label,
  type Project,
  type Relation,
  type Role,
  deriveProjectKey,
  slugify,
  suggestSlug,
  suggestProjectKey,
  workspaceSlugSchema,
} from "../src/shared/model";
import * as schema from "../src/worker/db/schema";
import { WorkspaceService } from "../src/worker/service/workspace-service";
import { actor, errorOf, workspace } from "./helpers";

const admin = actor("admin", "u-admin");

async function withProject(backlogEnabled = true) {
  const ws = await workspace();
  // run() also registers the actor as a member.
  const project = (await ws.stub.run(admin, {
    op: "createProject",
    input: { key: "QUO", name: "Quollo", backlogEnabled },
  })) as { project: Project };
  return { ...ws, project: project.project };
}

describe("project keys and slugs", () => {
  it("takes a word's first letters or several words' initials", () => {
    expect(deriveProjectKey("hod")).toBe("HOD");
    expect(deriveProjectKey("quollo")).toBe("QUO");
    expect(deriveProjectKey("My Team")).toBe("MT");
    expect(deriveProjectKey("kiln-app")).toBe("KA");
  });

  it("skips leading digits and keeps accented letters", () => {
    expect(deriveProjectKey("9 Lives Studio")).toBe("LS");
    expect(deriveProjectKey("9lives")).toBe("LIV");
    expect(deriveProjectKey("Équipe")).toBe("EQU");
  });

  it("suggests nothing when the name has no usable key, and the server falls back", () => {
    for (const name of ["x", "42", "日本", ""]) {
      expect(suggestProjectKey(name)).toBeNull();
      expect(deriveProjectKey(name)).toBe("ISS");
    }
  });

  it("slugifies names into valid workspace URLs", () => {
    expect(slugify("Acme Corp")).toBe("acme-corp");
    expect(slugify("Jane Doe")).toBe("jane-doe");
    expect(slugify("Équipe Été")).toBe("equipe-ete");
    expect(slugify("x")).toBe("workspace");
    expect(slugify("日本")).toBe("workspace");
    expect(slugify("MCP")).toBe("workspace");
    expect(suggestSlug("日本")).toBeNull();
    expect(workspaceSlugSchema.safeParse("authorize").success).toBe(false);
    const long = slugify("a".repeat(60));
    expect(long).toHaveLength(34);
    for (const name of ["Acme Corp", "-x-", "a".repeat(60), "9 Lives"])
      expect(workspaceSlugSchema.safeParse(`${slugify(name)}-x7k2`).success).toBe(true);
  });
});

describe("issues", () => {
  it("numbers issues per project and derives keys", async () => {
    const { stub, project } = await withProject();
    const a = (await stub.run(admin, {
      op: "createIssue",
      input: { projectId: project.id, title: "First" },
    })) as {
      issue: Issue;
    };
    const b = (await stub.run(admin, {
      op: "createIssue",
      input: { projectId: project.id, title: "Second" },
    })) as {
      issue: Issue;
    };
    expect([a.issue.key, b.issue.key]).toEqual(["QUO-1", "QUO-2"]);
    expect(a.issue.status).toBe("backlog");
  });

  it("rejects Backlog when the project disabled it, and defaults to Todo", async () => {
    const { stub, project } = await withProject(false);
    const created = (await stub.run(admin, {
      op: "createIssue",
      input: { projectId: project.id, title: "No backlog" },
    })) as { issue: Issue };
    expect(created.issue.status).toBe("todo");
    expect(
      await errorOf(() =>
        stub.run(admin, { op: "updateIssue", input: { id: created.issue.id, status: "backlog" } }),
      ),
    ).toMatch(/Backlog is disabled/);
  });

  it("blocks writes from read-only members", async () => {
    const { stub, project } = await withProject();
    const viewer = actor("readonly", "u-viewer");
    expect(
      await errorOf(() =>
        stub.run(viewer, { op: "createIssue", input: { projectId: project.id, title: "Nope" } }),
      ),
    ).toMatch(/needs the user role/);
    // ...but reads work.
    await expect(stub.run(viewer, { op: "listProjects" })).resolves.toHaveLength(1);
  });

  it("only admins create projects", async () => {
    const { stub } = await workspace();
    expect(
      await errorOf(() =>
        stub.run(actor("user", "u-user"), {
          op: "createProject",
          input: { key: "ABC", name: "x" },
        }),
      ),
    ).toMatch(/needs the admin role/);
  });

  it("prevents parent cycles", async () => {
    const { stub, project } = await withProject();
    const create = async (title: string, parentId: string | null = null) =>
      (
        (await stub.run(admin, {
          op: "createIssue",
          input: { projectId: project.id, title, parentId },
        })) as {
          issue: Issue;
        }
      ).issue;
    const parent = await create("Parent");
    const child = await create("Child", parent.id);
    expect(
      await errorOf(() =>
        stub.run(admin, { op: "updateIssue", input: { id: parent.id, parentId: child.id } }),
      ),
    ).toMatch(/own ancestor/);
  });
});

describe("search", () => {
  it("finds issues by words in the description, with prefix matching", async () => {
    const { stub, project } = await withProject();
    await stub.run(admin, {
      op: "createIssue",
      input: {
        projectId: project.id,
        title: "Login page",
        description: "Rendering glitch in Safari",
      },
    });
    await stub.run(admin, {
      op: "createIssue",
      input: { projectId: project.id, title: "Unrelated" },
    });
    const hits = (await stub.run(admin, { op: "search", query: "safar" })) as Issue[];
    expect(hits.map((i) => i.title)).toEqual(["Login page"]);
  });

  it("matches a 1-letter last word only whole, and 2+ letters as a prefix", async () => {
    const { stub, project } = await withProject();
    await stub.run(admin, {
      op: "createIssue",
      input: { projectId: project.id, title: "Safari glitch" },
    });
    expect(await stub.run(admin, { op: "search", query: "s" })).toEqual([]);
    expect(
      ((await stub.run(admin, { op: "search", query: "sa" })) as Issue[]).map((i) => i.title),
    ).toEqual(["Safari glitch"]);
    // Mid-typing "safari g": the 1-letter word waits for a second letter instead of emptying results.
    expect(
      ((await stub.run(admin, { op: "search", query: "safari g" })) as Issue[]).map((i) => i.title),
    ).toEqual(["Safari glitch"]);
  });

  it("keeps the index in sync on update", async () => {
    const { stub, project } = await withProject();
    const { issue } = (await stub.run(admin, {
      op: "createIssue",
      input: { projectId: project.id, title: "Old title" },
    })) as { issue: Issue };
    await stub.run(admin, { op: "updateIssue", input: { id: issue.id, title: "Brand new" } });
    expect(await stub.run(admin, { op: "search", query: "old" })).toEqual([]);
    expect(((await stub.run(admin, { op: "search", query: "brand" })) as Issue[])[0]?.id).toBe(
      issue.id,
    );
  });
});

describe("findIssues", () => {
  it("filters in SQL and counts every match, not just the page", async () => {
    const { stub, project, withService } = await withProject();
    const create = (title: string, extra: Record<string, unknown> = {}) =>
      stub.run(admin, { op: "createIssue", input: { projectId: project.id, title, ...extra } });
    await create("Crash on login", { status: "todo", assigneeId: admin.userId });
    await create("Crash on logout", { status: "todo" });
    await create("Crash on save", { status: "done", assigneeId: admin.userId });
    await create("Unrelated", { status: "todo" });

    const crashes = await withService((svc) => svc.findIssues({ query: "crash", limit: 2 }));
    expect(crashes.total).toBe(3);
    expect(crashes.issues).toHaveLength(2);
    expect(crashes.hasMore).toBe(true);
    const rest = await withService((svc) =>
      svc.findIssues({ query: "crash", limit: 2, offset: 2 }),
    );
    expect(rest.issues).toHaveLength(1);
    expect(rest.hasMore).toBe(false);

    const mine = await withService((svc) =>
      svc.findIssues({ query: "crash", status: "todo", assigneeId: admin.userId, limit: 10 }),
    );
    expect(mine.issues.map((i) => i.title)).toEqual(["Crash on login"]);

    const unassigned = await withService((svc) =>
      svc.findIssues({ assigneeId: null, status: "todo", limit: 10 }),
    );
    expect(unassigned.issues.map((i) => i.title).toSorted()).toEqual([
      "Crash on logout",
      "Unrelated",
    ]);
    expect(unassigned.total).toBe(2);

    expect(await withService((svc) => svc.findIssues({ projectId: "nope", limit: 10 }))).toEqual({
      issues: [],
      total: 0,
      totalCapped: false,
      hasMore: false,
    });
    expect(await withService((svc) => svc.findIssues({ query: "!!", limit: 10 }))).toEqual({
      issues: [],
      total: 0,
      totalCapped: false,
      hasMore: false,
    });
  });

  it("stops counting past the cap, and still pages", async () => {
    const { stub, project, withService } = await withProject();
    for (const title of ["One", "Two", "Three", "Four"]) {
      await stub.run(admin, { op: "createIssue", input: { projectId: project.id, title } });
    }
    const capped = { maxTotal: 2 };
    const first = await withService((svc) => svc.findIssues({ limit: 1 }), capped);
    expect(first).toMatchObject({ total: 2, totalCapped: true, hasMore: true });
    const last = await withService((svc) => svc.findIssues({ limit: 1, offset: 3 }), capped);
    expect(last).toMatchObject({ total: 2, totalCapped: true, hasMore: false });
    expect(last.issues).toHaveLength(1);
  });
});

describe("commentsPage", () => {
  it("pages comments newest first", async () => {
    const { stub, project, withService } = await withProject();
    const { issue } = (await stub.run(admin, {
      op: "createIssue",
      input: { projectId: project.id, title: "Chatty" },
    })) as { issue: Issue };
    for (const body of ["one", "two", "three"]) {
      await stub.run(admin, { op: "addComment", input: { issueId: issue.id, body } });
    }
    const first = await withService((svc) => svc.commentsPage(issue.id, { limit: 2 }));
    expect(first.total).toBe(3);
    expect(first.comments.map((c) => c.body)).toEqual(["three", "two"]);
    const second = await withService((svc) => svc.commentsPage(issue.id, { limit: 2, offset: 2 }));
    expect(second.comments.map((c) => c.body)).toEqual(["one"]);
  });
});

describe("change log", () => {
  it("returns ordered deltas since a version", async () => {
    const { stub, project, withService } = await withProject();
    const since = await withService((svc) => svc.version());
    await stub.run(admin, { op: "createIssue", input: { projectId: project.id, title: "A" } });
    await stub.run(admin, { op: "createIssue", input: { projectId: project.id, title: "B" } });
    const changes = await withService((svc) => svc.changesSince(since));
    expect(changes?.map((c) => [c.entity, (c.row as Issue).title])).toEqual([
      ["issue", "A"],
      ["issue", "B"],
    ]);
    expect(changes?.[1]!.version).toBeGreaterThan(changes![0]!.version);
    expect(await withService((svc) => svc.changesSince(svc.version()))).toEqual([]);
  });

  it("never exposes the internal seq column", async () => {
    const { stub, project, withService } = await withProject();
    const since = await withService((svc) => svc.version());
    const issue = await newIssue(stub, project, "Private key");
    const { comment } = (await stub.run(admin, {
      op: "addComment",
      input: { issueId: issue.id, body: "hi" },
    })) as { comment: Comment };
    const changes = await withService((svc) => svc.changesSince(since));
    const snap = await withService((svc) => svc.snapshot());
    const listed = await withService((svc) => svc.commentsFor(issue.id));
    const paged = await withService((svc) => svc.commentsPage(issue.id, { limit: 5 }));
    expect(comment).not.toHaveProperty("seq");
    for (const row of [
      issue,
      snap.issues[0],
      changes?.[0]?.row,
      changes?.at(-1)?.row,
      listed[0],
      paged.comments[0],
    ]) {
      expect(row).toBeDefined();
      expect(row).not.toHaveProperty("seq");
    }
  });

  it("snapshot carries the current version", async () => {
    const { withService } = await withProject();
    const snap = await withService((svc) => svc.snapshot());
    expect(snap.projects.map((p) => p.key)).toEqual(["QUO"]);
    expect(snap.version).toBeGreaterThan(0);
  });

  it("snapshot includes labels and relations", async () => {
    const { stub, project, withService } = await withProject();
    const a = await newIssue(stub, project, "A");
    const b = await newIssue(stub, project, "B");
    const label = await newLabel(stub, "Bug");
    await stub.run(admin, { op: "updateIssue", input: { id: a.id, labelIds: [label.id] } });
    await stub.run(admin, {
      op: "addRelation",
      input: { fromId: a.id, toId: b.id, type: "blocks" },
    });
    const snap = await withService((svc) => svc.snapshot());
    expect(snap.labels.map((l) => l.name)).toEqual(["Bug"]);
    expect(snap.relations).toEqual([
      { id: `${a.id}:blocks:${b.id}`, fromId: a.id, toId: b.id, type: "blocks" },
    ]);
    expect(snap.issues.find((i) => i.id === a.id)?.labelIds).toEqual([label.id]);
  });

  it("snapshot leaves comments out; they load per issue", async () => {
    const { stub, project, withService } = await withProject();
    const a = await newIssue(stub, project, "A");
    const b = await newIssue(stub, project, "B");
    await stub.run(admin, { op: "addComment", input: { issueId: a.id, body: "first" } });
    await stub.run(admin, { op: "addComment", input: { issueId: a.id, body: "second" } });
    await stub.run(admin, { op: "addComment", input: { issueId: b.id, body: "other" } });
    const snap = await withService((svc) => svc.snapshot());
    expect("comments" in snap).toBe(false);
    expect((await withService((svc) => svc.commentsFor(a.id))).map((c) => c.body)).toEqual([
      "first",
      "second",
    ]);
  });
});

type Stub = Awaited<ReturnType<typeof withProject>>["stub"];

async function newIssue(
  stub: Stub,
  project: Project,
  title: string,
  extra: Record<string, unknown> = {},
) {
  return (
    (await stub.run(admin, {
      op: "createIssue",
      input: { projectId: project.id, title, ...extra },
    })) as { issue: Issue }
  ).issue;
}

async function newLabel(stub: Stub, name: string, who = admin) {
  return ((await stub.run(who, { op: "createLabel", input: { name } })) as { label: Label }).label;
}

describe("deleting", () => {
  it("deletes an issue with its comments, labels and relations, and orphans its children", async () => {
    const { stub, project, withService } = await withProject();
    const label = await newLabel(stub, "Bug");
    const parent = await newIssue(stub, project, "Doomed parent", { labelIds: [label.id] });
    const child = await newIssue(stub, project, "Survivor", { parentId: parent.id });
    const other = await newIssue(stub, project, "Other");
    await stub.run(admin, { op: "addComment", input: { issueId: parent.id, body: "hi" } });
    await stub.run(admin, {
      op: "addRelation",
      input: { fromId: other.id, toId: parent.id, type: "blocks" },
    });

    const { changes } = await withService((svc) => svc.deleteIssue(admin, { id: parent.id }));
    expect(changes.map((c) => `${c.entity}:${c.op}`)).toEqual([
      "comment:delete",
      "relation:delete",
      "issue:upsert",
      "issue:delete",
    ]);

    const snap = await withService((svc) => svc.snapshot());
    expect(snap.issues.map((i) => i.title).toSorted()).toEqual(["Other", "Survivor"]);
    expect(snap.issues.find((i) => i.id === child.id)?.parentId).toBeNull();
    expect(await withService((svc) => svc.commentsFor(parent.id))).toEqual([]);
    expect(snap.relations).toEqual([]);
    // Private field via bracket access: the link table has no public reader.
    expect(await withService((svc) => svc["db"].select().from(schema.issueLabels).all())).toEqual(
      [],
    );
    expect(await stub.run(admin, { op: "search", query: "doomed" })).toEqual([]);
  });

  it("does not let read-only members delete", async () => {
    const { stub, project } = await withProject();
    const issue = await newIssue(stub, project, "Keep me");
    expect(
      await errorOf(() =>
        stub.run(actor("readonly", "u-viewer"), { op: "deleteIssue", input: { id: issue.id } }),
      ),
    ).toMatch(/needs the user role/);
  });

  it("lets only the author or an admin delete a comment", async () => {
    const { stub, project, withService } = await withProject();
    const issue = await newIssue(stub, project, "Thread");
    const alice = actor("user", "u-alice");
    const bob = actor("user", "u-bob");
    const { comment } = (await stub.run(alice, {
      op: "addComment",
      input: { issueId: issue.id, body: "mine" },
    })) as {
      comment: Comment;
    };
    expect(
      await errorOf(() => withService((svc) => svc.deleteComment(bob, { id: comment.id }))),
    ).toMatch(/author or an admin/);
    await withService((svc) => svc.deleteComment(alice, { id: comment.id }));
    const second = (await stub.run(alice, {
      op: "addComment",
      input: { issueId: issue.id, body: "again" },
    })) as {
      comment: Comment;
    };
    await withService((svc) => svc.deleteComment(admin, { id: second.comment.id }));
    expect(await withService((svc) => svc.commentsFor(issue.id))).toEqual([]);
  });

  it("deletes a project with all its issues (admin only)", async () => {
    const { stub, project, withService } = await withProject();
    await newIssue(stub, project, "One");
    await newIssue(stub, project, "Two");
    expect(
      await errorOf(() =>
        withService((svc) => svc.deleteProject(actor("user", "u-user"), { id: project.id })),
      ),
    ).toMatch(/needs the admin role/);
    await withService((svc) => svc.deleteProject(admin, { id: project.id }));
    const snap = await withService((svc) => svc.snapshot());
    expect(snap.projects).toEqual([]);
    expect(snap.issues).toEqual([]);
  });
});

describe("labels", () => {
  it("creates labels idempotently, ignoring case", async () => {
    const { stub } = await withProject();
    const user = actor("user", "u-user");
    const a = await newLabel(stub, "Bug", user);
    const b = await newLabel(stub, "bug", user);
    expect(b.id).toBe(a.id);
    expect(a.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(await stub.run(admin, { op: "listLabels" })).toHaveLength(1);
  });

  it("rejects renaming a label to another's name in a different case", async () => {
    const { stub, withService } = await withProject();
    const bug = await newLabel(stub, "Bug");
    await newLabel(stub, "feature");
    expect(
      await errorOf(() =>
        withService((svc) => svc.updateLabel(admin, { id: bug.id, name: "FEATURE" })),
      ),
    ).toMatch(/already exists/);
    // A label may change its own case.
    const { label } = await withService((svc) =>
      svc.updateLabel(admin, { id: bug.id, name: "BUG" }),
    );
    expect(label.name).toBe("BUG");
  });

  it("sets and clears an issue's labels, and rejects unknown ones", async () => {
    const { stub, project } = await withProject();
    const bug = await newLabel(stub, "Bug");
    const ui = await newLabel(stub, "UI");
    const issue = await newIssue(stub, project, "Labelled", { labelIds: [bug.id] });
    expect(issue.labelIds).toEqual([bug.id]);
    const update = async (labelIds: string[]) =>
      (
        (await stub.run(admin, { op: "updateIssue", input: { id: issue.id, labelIds } })) as {
          issue: Issue;
        }
      ).issue;
    expect((await update([ui.id, bug.id])).labelIds).toEqual([bug.id, ui.id]);
    expect((await update([])).labelIds).toEqual([]);
    expect(
      await errorOf(() =>
        stub.run(admin, { op: "updateIssue", input: { id: issue.id, labelIds: ["nope"] } }),
      ),
    ).toMatch(/Label nope not found/);
  });

  it("only admins rename or delete labels; deleting removes it from issues", async () => {
    const { stub, project, withService } = await withProject();
    const bug = await newLabel(stub, "Bug");
    const issue = await newIssue(stub, project, "Labelled", { labelIds: [bug.id] });
    const user = actor("user", "u-user");
    expect(
      await errorOf(() => withService((svc) => svc.deleteLabel(user, { id: bug.id }))),
    ).toMatch(/needs the admin role/);
    expect(
      await errorOf(() =>
        withService((svc) => svc.updateLabel(user, { id: bug.id, name: "Defect" })),
      ),
    ).toMatch(/needs the admin role/);
    const { changes } = await withService((svc) => svc.deleteLabel(admin, { id: bug.id }));
    expect(changes.map((c) => `${c.entity}:${c.op}`)).toEqual(["issue:upsert", "label:delete"]);
    expect((changes[0]!.row as Issue).labelIds).toEqual([]);
    const { issue: after } = (await stub.run(admin, { op: "getIssue", idOrKey: issue.id })) as {
      issue: Issue;
    };
    expect(after.labelIds).toEqual([]);
  });
});

describe("relations", () => {
  it("rejects self-relations and duplicates, and can be removed", async () => {
    const { stub, project, withService } = await withProject();
    const a = await newIssue(stub, project, "A");
    const b = await newIssue(stub, project, "B");
    const add = (fromId: string, toId: string, type: string) =>
      stub.run(admin, { op: "addRelation", input: { fromId, toId, type } }) as Promise<{
        relation: Relation;
      }>;

    expect(await errorOf(() => add(a.id, a.id, "blocks"))).toMatch(/itself/);
    await add(a.id, b.id, "blocks");
    expect(await errorOf(() => add(a.id, b.id, "blocks"))).toMatch(/already related/);
    await add(b.id, a.id, "blocks"); // reverse blocking is a different relation
    await add(a.id, b.id, "related");
    expect(await errorOf(() => add(b.id, a.id, "related"))).toMatch(/already related/);

    const got = (await stub.run(admin, { op: "getIssue", idOrKey: "QUO-1" })) as {
      relations: { type: string; issue: { key: string } }[];
    };
    expect(got.relations.map((r) => `${r.type} ${r.issue.key}`).toSorted()).toEqual([
      "blocked_by QUO-2",
      "blocks QUO-2",
      "related QUO-2",
    ]);

    await stub.run(admin, {
      op: "removeRelation",
      input: { fromId: a.id, toId: b.id, type: "blocks" },
    });
    expect(
      (await withService((svc) => svc.relationsFor(a.id))).map((r) => r.type).toSorted(),
    ).toEqual(["blocks", "related"]);
    expect(
      await errorOf(() =>
        stub.run(admin, {
          op: "removeRelation",
          input: { fromId: a.id, toId: b.id, type: "blocks" },
        }),
      ),
    ).toMatch(/does not exist/);
  });
});

describe("role table", () => {
  /**
   * The minimum role for every WorkspaceService method; `null` means no role check (reads and
   * internals). Adding a method without listing it here fails the first test, so every new write
   * gets a deliberate decision.
   */
  const MIN_ROLE: Record<string, Role | null> = {
    snapshot: null,
    changesSince: null,
    version: null,
    getIssue: null,
    listProjects: null,
    listIssues: null,
    listMembers: null,
    commentsFor: null,
    listLabels: null,
    relationsFor: null,
    subIssues: null,
    search: null,
    findIssues: null,
    commentsPage: null,
    issueKeys: null,
    isRemoved: null,
    ensureMember: null,
    // Takes no actor: the Worker checks the caller is an admin (settings.ts).
    removeMember: null,
    createProject: "admin",
    updateProject: "admin",
    createIssue: "user",
    updateIssue: "user",
    addComment: "user",
    deleteIssue: "user",
    deleteComment: "user",
    deleteProject: "admin",
    createLabel: "user",
    updateLabel: "admin",
    deleteLabel: "admin",
    addRelation: "user",
    removeRelation: "user",
    importIssues: "admin",
    // Private helpers (TypeScript `private` is still on the prototype at runtime).
    deleteIssueRows: null,
    setLabels: null,
    requireLabels: null,
    requireLabel: null,
    findLabelByName: null,
    tx: null,
    log: null,
    trimLog: null,
    findIssue: null,
    issueRows: null,
    requireMember: null,
    requireParent: null,
    height: null,
    count: null,
    requireUnder: null,
    requireSpace: null,
    relationExists: null,
    requireRelationRoom: null,
    findOrCreateLabel: null,
  };

  it("classifies every service method", () => {
    const methods = Object.getOwnPropertyNames(WorkspaceService.prototype).filter(
      (m) => m !== "constructor",
    );
    expect(methods.toSorted()).toEqual(Object.keys(MIN_ROLE).toSorted());
  });

  it("rejects every write from the role just below its minimum", async () => {
    const { withService } = await workspace();
    const below: Record<Role, Role | null> = { readonly: null, user: "readonly", admin: "user" };
    for (const [method, min] of Object.entries(MIN_ROLE)) {
      if (!min) continue;
      const weaker = below[min]!;
      const err = await errorOf(() =>
        withService((svc) =>
          (svc as unknown as Record<string, (a: Actor, raw: unknown) => unknown>)[method]!(
            actor(weaker, "u-weak"),
            {},
          ),
        ),
      );
      expect(err, `${method} as ${weaker}`).toMatch(new RegExp(`needs the ${min} role`));
    }
  });
});

describe("query plans", () => {
  // Durable Object SQLite bills rows scanned: these hot queries must read only index entries.
  // Each mirrors a query in workspace-service.ts; keep them in step.
  const hot: Record<string, string> = {
    commentsPage:
      "SELECT * FROM comments WHERE issue_id = ? ORDER BY created_at DESC, seq DESC LIMIT 20",
    commentsAll: "SELECT * FROM comments WHERE issue_id = ? ORDER BY created_at, seq",
    commentCount: "SELECT count(*) FROM comments WHERE issue_id = ?",
    deleteLabel: "SELECT issue_id FROM issue_labels WHERE label_id = ?",
    findIssues:
      "SELECT issues.id FROM issues ORDER BY issues.updated_at DESC, issues.id DESC LIMIT 50",
    findIssuesByAssignee:
      "SELECT issues.id FROM issues WHERE issues.assignee_id = ? ORDER BY issues.updated_at DESC, issues.id DESC LIMIT 50",
    findIssuesByProject:
      "SELECT issues.id FROM issues WHERE issues.project_id = ? ORDER BY issues.updated_at DESC, issues.id DESC LIMIT 50",
    findIssuesByStatus:
      "SELECT issues.id FROM issues WHERE issues.status = ? ORDER BY issues.updated_at DESC, issues.id DESC LIMIT 50",
    findIssuesCount:
      "SELECT count(*) FROM (SELECT 1 FROM issues WHERE issues.project_id = ? LIMIT 1001)",
    issueByKey:
      "SELECT issues.id FROM issues JOIN projects ON projects.id = issues.project_id WHERE projects.key = ? AND issues.number = 1",
    projectIssues: "SELECT id FROM issues WHERE project_id = ?",
    relations: "SELECT * FROM issue_relations WHERE from_id = ? OR to_id = ?",
    issueLabels: `SELECT issue_labels.issue_id, issue_labels.label_id FROM issue_labels
        JOIN labels ON labels.id = issue_labels.label_id
        JOIN issues ON issues.id = issue_labels.issue_id
        JOIN projects ON projects.id = issues.project_id
        WHERE issues.id IN (?, ?) ORDER BY lower(labels.name)`,
    labelByName: "SELECT * FROM labels WHERE lower(name) = lower(?)",
    issueById: "SELECT * FROM issues WHERE id = ?",
    issueBySourceRef: "SELECT id, project_id FROM issues WHERE source_ref = ?",
    subIssueCount: "SELECT count(*) FROM issues WHERE parent_id = ?",
    subIssueDepth: `WITH RECURSIVE sub(id, depth) AS (
        SELECT ?, 1
        UNION ALL
        SELECT issues.id, sub.depth + 1 FROM issues JOIN sub ON issues.parent_id = sub.id
        WHERE sub.depth <= 5
      ) SELECT max(depth) AS h FROM sub`,
  };

  const sortsSmallResult = new Set(["issueLabels"]);

  it.each(Object.entries(hot))("%s uses an index and needs no sort", async (name, query) => {
    const { rawSql } = await workspace();
    const params = Array.from({ length: query.split("?").length - 1 }, () => "x");
    const plan = (await rawSql(`EXPLAIN QUERY PLAN ${query}`, ...params))
      .map((r) => r.detail as string)
      .join("\n");
    // A SCAN of a table (not of an index or the CTE) reads every row.
    expect(plan).not.toMatch(
      /SCAN (issues|issue_labels|issue_relations|labels|comments|projects)(?! USING (COVERING )?INDEX)/,
    );
    // The label join may sort: only the few label rows of the issues it was given.
    expect(plan).not.toMatch(sortsSmallResult.has(name) ? /SCAN/ : /TEMP B-TREE/);
  });
});

describe("import", () => {
  type Imported = {
    issues: { ref: string; key: string; created: boolean }[];
    unresolved: string[];
  };
  const importIssues = (stub: Awaited<ReturnType<typeof withProject>>["stub"], issues: unknown[]) =>
    stub.run(admin, { op: "importIssues", input: { project: "QUO", issues } }) as Promise<Imported>;
  const getIssue = async (stub: Awaited<ReturnType<typeof withProject>>["stub"], key: string) =>
    (await stub.run(admin, { op: "getIssue", idOrKey: key })) as {
      issue: Issue;
      labels: Label[];
      relations: { type: string; issue: { key: string } }[];
      comments: Comment[];
    };

  it("keeps numbers, links parents and relations within a batch, and keeps dates", async () => {
    const { stub } = await withProject();
    const result = await importIssues(stub, [
      { ref: "KIL-3", title: "Parent", createdAt: "2026-01-02T03:04:05.000Z", labels: ["Bug"] },
      {
        ref: "KIL-12",
        title: "Child",
        status: "done",
        parent: "KIL-3",
        relations: [{ type: "blocked_by", ref: "KIL-3" }],
        comments: [{ author: "Dana", body: "Looks good", createdAt: "2026-02-01T00:00:00Z" }],
      },
    ]);
    expect(result.issues).toEqual([
      { ref: "KIL-3", key: "QUO-3", created: true },
      { ref: "KIL-12", key: "QUO-12", created: true },
    ]);
    expect(result.unresolved).toEqual([]);

    const parent = await getIssue(stub, "QUO-3");
    expect(parent.issue.createdAt).toBe(Date.parse("2026-01-02T03:04:05.000Z"));
    expect(parent.labels.map((l) => l.name)).toEqual(["Bug", "Migrated"]);
    expect(parent.relations).toEqual([
      expect.objectContaining({
        type: "blocks",
        issue: expect.objectContaining({ key: "QUO-12" }),
      }),
    ]);

    const child = await getIssue(stub, "QUO-12");
    expect(child.issue.parentId).toBe(parent.issue.id);
    expect(child.issue.status).toBe("done");
    expect(child.comments).toEqual([
      expect.objectContaining({
        authorId: admin.userId,
        authorName: "Dana",
        body: "Looks good",
        createdAt: Date.parse("2026-02-01T00:00:00Z"),
      }),
    ]);

    // Native issues continue after the highest imported number.
    const next = (await stub.run(admin, {
      op: "createIssue",
      input: { projectId: parent.issue.projectId, title: "Native" },
    })) as { issue: Issue };
    expect(next.issue.key).toBe("QUO-13");
  });

  it("re-imports by ref without duplicates, and links refs from earlier batches", async () => {
    const { stub } = await withProject();
    const first = await importIssues(stub, [
      { ref: "KIL-1", title: "One", relations: [{ type: "related", ref: "KIL-2" }] },
    ]);
    expect(first.unresolved).toEqual(["KIL-1: related KIL-2 is not imported yet"]);

    await importIssues(stub, [{ ref: "KIL-2", title: "Two", parent: "KIL-1" }]);
    const again = await importIssues(stub, [
      {
        ref: "KIL-1",
        title: "One, renamed",
        labels: ["Feature"],
        relations: [{ type: "related", ref: "KIL-2" }],
        comments: [{ author: "Dana", body: "Hi", createdAt: "2026-03-01T00:00:00Z" }],
      },
    ]);
    expect(again).toEqual({
      issues: [{ ref: "KIL-1", key: "QUO-1", created: false }],
      unresolved: [],
    });
    await importIssues(stub, [
      {
        ref: "KIL-1",
        title: "One, renamed",
        relations: [{ type: "related", ref: "KIL-2" }],
        comments: [{ author: "Dana", body: "Hi", createdAt: "2026-03-01T00:00:00Z" }],
      },
    ]);

    const one = await getIssue(stub, "QUO-1");
    expect(one.issue.title).toBe("One, renamed");
    expect(one.labels.map((l) => l.name)).toEqual(["Migrated"]);
    expect(one.relations).toHaveLength(1);
    expect(one.comments).toHaveLength(1);
    expect((await getIssue(stub, "QUO-2")).issue.parentId).toBe(one.issue.id);
    expect((await stub.run(admin, { op: "listIssues" })) as Issue[]).toHaveLength(2);
  });

  it("refuses a ref already imported into another project", async () => {
    const { stub } = await withProject();
    await stub.run(admin, { op: "createProject", input: { key: "SEC", name: "Second" } });
    await importIssues(stub, [{ ref: "KIL-1", title: "A" }]);
    expect(
      await errorOf(() =>
        stub.run(admin, {
          op: "importIssues",
          input: { project: "SEC", issues: [{ ref: "KIL-1", title: "A" }] },
        }),
      ),
    ).toMatch(/already imported as QUO-1/);
  });

  it("falls back to the next number once the project has a native issue", async () => {
    const { stub, project } = await withProject();
    await stub.run(admin, { op: "createIssue", input: { projectId: project.id, title: "Native" } });
    const result = await importIssues(stub, [{ ref: "KIL-7", title: "Imported" }]);
    expect(result.issues[0]!.key).toBe("QUO-2");
  });

  it("maps backlog to todo when the project has no backlog", async () => {
    const { stub } = await withProject(false);
    await importIssues(stub, [{ ref: "KIL-1", title: "Old", status: "backlog" }]);
    expect((await getIssue(stub, "QUO-1")).issue.status).toBe("todo");
  });

  it("is admin-only and all-or-nothing", async () => {
    const { stub } = await withProject();
    const member = actor("user", "u-user");
    expect(
      await errorOf(() =>
        stub.run(member, {
          op: "importIssues",
          input: { project: "QUO", issues: [{ ref: "KIL-1", title: "A" }] },
        }),
      ),
    ).toMatch(/admin/);

    // The second issue's parent would make a cycle with an earlier batch: nothing is written.
    await importIssues(stub, [{ ref: "KIL-1", title: "A" }]);
    await importIssues(stub, [{ ref: "KIL-2", title: "B", parent: "KIL-1" }]);
    expect(
      await errorOf(() =>
        importIssues(stub, [
          { ref: "KIL-3", title: "C" },
          { ref: "KIL-1", title: "A", parent: "KIL-2" },
        ]),
      ),
    ).toMatch(/ancestor/);
    expect((await stub.run(admin, { op: "listIssues" })) as Issue[]).toHaveLength(2);

    expect(
      await errorOf(() =>
        importIssues(stub, [
          { ref: "KIL-9", title: "A" },
          { ref: "KIL-9", title: "B" },
        ]),
      ),
    ).toMatch(/twice/);
  });
});

describe("project settings", () => {
  it("renames a project and leaves its key and issues alone", async () => {
    const { withService } = await workspace();
    const { project } = await withService((svc) =>
      svc.createProject(admin, { key: "REN", name: "Old" }),
    );
    const { project: renamed, changes } = await withService((svc) =>
      svc.updateProject(admin, { id: project.id, name: " New " }),
    );
    expect(renamed).toEqual({ ...project, name: "New" });
    expect(changes.map((c) => c.entity)).toEqual(["project"]);
  });

  it("moves only that project's Backlog issues to Todo when Backlog is turned off", async () => {
    const { withService } = await workspace();
    await withService((svc) => {
      svc.ensureMember(admin);
      const a = svc.createProject(admin, { key: "AAA", name: "A" }).project;
      const b = svc.createProject(admin, { key: "BBB", name: "B" }).project;
      for (const p of [a, b]) {
        svc.createIssue(admin, { projectId: p.id, title: "later" });
        svc.createIssue(admin, { projectId: p.id, title: "finished", status: "done" });
      }
      const { changes } = svc.updateProject(admin, { id: a.id, backlogEnabled: false });
      expect(changes.map((c) => c.entity)).toEqual(["project", "issue"]);
      expect(svc.getIssue("AAA-1").status).toBe("todo");
      expect(svc.getIssue("AAA-2").status).toBe("done");
      expect(svc.getIssue("BBB-1").status).toBe("backlog");
      // On again: nothing moves back.
      expect(svc.updateProject(admin, { id: a.id, backlogEnabled: true }).changes).toHaveLength(1);
      expect(svc.getIssue("AAA-1").status).toBe("todo");
    });
  });
});

describe("removed members", () => {
  it("keep their issues and name, can't be assigned, and are back once they rejoin", async () => {
    const { withService } = await workspace();
    await withService((svc) => {
      const gone = actor("user", "u-gone");
      svc.ensureMember(admin);
      svc.ensureMember(gone);
      const { project } = svc.createProject(admin, { key: "MEM", name: "M" });
      svc.createIssue(admin, { projectId: project.id, title: "theirs", assigneeId: "u-gone" });
      expect(svc.removeMember("u-gone")).toHaveLength(1);
      expect(svc.removeMember("u-gone")).toEqual([]);

      const row = svc.snapshot().members.find((m) => m.id === "u-gone");
      expect(row).toMatchObject({ name: "u-gone", removed: true });
      expect(svc.getIssue("MEM-1").assigneeId).toBe("u-gone");
      // Editing their old issue still works; giving them another doesn't.
      svc.updateIssue(admin, { id: "MEM-1", title: "renamed" });
      const assign = () =>
        svc.createIssue(admin, { projectId: project.id, title: "new", assigneeId: "u-gone" });
      expect(assign).toThrow(/not a member/);

      expect(svc.ensureMember(gone)).toHaveLength(1);
      expect(assign().issue.assigneeId).toBe("u-gone");
    });
  });
});
