import { describe, expect, it } from "vitest";
import type { Issue, Project } from "../src/shared/model";
import { actor, errorOf, workspace } from "./helpers";

const admin = actor("admin", "u-admin");

async function withProject(backlogEnabled = true) {
  const ws = await workspace();
  // run() also registers the actor as a member.
  const project = (await ws.stub.run(admin, {
    op: "createProject",
    input: { key: "QUO", name: "Quolo", backlogEnabled },
  })) as { project: Project };
  return { ...ws, project: project.project };
}

describe("issues", () => {
  it("numbers issues per project and derives keys", async () => {
    const { stub, project } = await withProject();
    const a = (await stub.run(admin, { op: "createIssue", input: { projectId: project.id, title: "First" } })) as {
      issue: Issue;
    };
    const b = (await stub.run(admin, { op: "createIssue", input: { projectId: project.id, title: "Second" } })) as {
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
    expect(await errorOf(() => stub.run(admin, { op: "updateIssue", input: { id: created.issue.id, status: "backlog" } }))).toMatch(/Backlog is disabled/);
  });

  it("blocks writes from read-only members", async () => {
    const { stub, project } = await withProject();
    const viewer = actor("readonly", "u-viewer");
    expect(await errorOf(() => stub.run(viewer, { op: "createIssue", input: { projectId: project.id, title: "Nope" } }))).toMatch(/needs the user role/);
    // ...but reads work.
    await expect(stub.run(viewer, { op: "listProjects" })).resolves.toHaveLength(1);
  });

  it("only admins create projects", async () => {
    const { stub } = await workspace();
    expect(await errorOf(() => stub.run(actor("user", "u-user"), { op: "createProject", input: { key: "ABC", name: "x" } }))).toMatch(/needs the admin role/);
  });

  it("prevents parent cycles", async () => {
    const { stub, project } = await withProject();
    const create = async (title: string, parentId: string | null = null) =>
      ((await stub.run(admin, { op: "createIssue", input: { projectId: project.id, title, parentId } })) as {
        issue: Issue;
      }).issue;
    const parent = await create("Parent");
    const child = await create("Child", parent.id);
    expect(await errorOf(() => stub.run(admin, { op: "updateIssue", input: { id: parent.id, parentId: child.id } }))).toMatch(/own ancestor/);
  });
});

describe("search", () => {
  it("finds issues by words in the description, with prefix matching", async () => {
    const { stub, project } = await withProject();
    await stub.run(admin, {
      op: "createIssue",
      input: { projectId: project.id, title: "Login page", description: "Rendering glitch in Safari" },
    });
    await stub.run(admin, { op: "createIssue", input: { projectId: project.id, title: "Unrelated" } });
    const hits = (await stub.run(admin, { op: "search", query: "safar" })) as Issue[];
    expect(hits.map((i) => i.title)).toEqual(["Login page"]);
  });

  it("keeps the index in sync on update", async () => {
    const { stub, project } = await withProject();
    const { issue } = (await stub.run(admin, {
      op: "createIssue",
      input: { projectId: project.id, title: "Old title" },
    })) as { issue: Issue };
    await stub.run(admin, { op: "updateIssue", input: { id: issue.id, title: "Brand new" } });
    expect(await stub.run(admin, { op: "search", query: "old" })).toEqual([]);
    expect(((await stub.run(admin, { op: "search", query: "brand" })) as Issue[])[0]?.id).toBe(issue.id);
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

  it("snapshot carries the current version", async () => {
    const { withService } = await withProject();
    const snap = await withService((svc) => svc.snapshot());
    expect(snap.projects.map((p) => p.key)).toEqual(["QUO"]);
    expect(snap.version).toBeGreaterThan(0);
  });
});
