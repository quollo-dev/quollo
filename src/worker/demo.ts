import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { type Actor, DEMO_SLUG, type Priority, type Status } from "../shared/model";
import type * as schema from "./db/schema";
import { WorkspaceService } from "./service/workspace-service";

/**
 * The demo: a real workspace per visitor, filled with sample issues, deleted a day later. Its
 * people exist only as members of that workspace, not in the directory.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** How long a visitor's cookie opens their demo. */
export const DEMO_TTL_MS = DAY_MS;
/**
 * How long after that the workspace is deleted. Later, not at once: a socket let in after the
 * deletion would start an empty workspace that nothing deletes.
 */
export const DEMO_DELETE_GRACE_MS = 60 * 1000;

const person = (userId: string, name: string, role: Actor["role"] = "user"): Actor => ({
  userId,
  name,
  role,
  avatarUrl: null,
});

/** Who the visitor is. An admin, so nothing in the app is closed to them. */
export const DEMO_ACTOR = person("demo-you", "Demo User", "admin");

const PEOPLE = {
  you: DEMO_ACTOR,
  maya: person("demo-maya", "Maya Lind"),
  leo: person("demo-leo", "Leo Novak"),
  priya: person("demo-priya", "Priya Rao"),
};
type Person = keyof typeof PEOPLE;

/** What /api/me answers for a visitor in the demo `workspaceId`. */
export const demoMe = (workspaceId: string) => ({
  user: { id: DEMO_ACTOR.userId, name: DEMO_ACTOR.name, avatarUrl: DEMO_ACTOR.avatarUrl },
  workspaces: [{ workspaceId, slug: DEMO_SLUG, name: "Demo", role: DEMO_ACTOR.role }],
  devLogin: false,
  demo: true,
});

const PROJECTS = { APP: "Mobile app", WEB: "Website" };

const LABELS = {
  bug: "#eb5757",
  feature: "#5e6ad2",
  design: "#e255a1",
  performance: "#f2994a",
  accessibility: "#26b5ce",
  docs: "#8a8f98",
};

type SampleIssue = {
  /** Its name within this file, for `parent` and `blocks`. */
  ref?: string;
  project: keyof typeof PROJECTS;
  title: string;
  description?: string;
  status: Status;
  priority?: Priority;
  by: Person;
  assignee?: Person;
  labels?: (keyof typeof LABELS)[];
  /** Days ago it was filed. */
  age: number;
  /** Days from today. */
  due?: number;
  parent?: string;
  /** An earlier issue this one blocks. */
  blocks?: string;
  /** Oldest first, each some hours after the last. */
  comments?: [Person, string][];
};

/** Oldest first, so the numbers rise with the dates. */
const ISSUES: SampleIssue[] = [
  {
    project: "WEB",
    title: "Move the marketing site to the new domain",
    status: "done",
    priority: 2,
    by: "maya",
    assignee: "leo",
    age: 34,
    comments: [["leo", "Redirects are in place. Old links keep working."]],
  },
  {
    project: "APP",
    title: "Crash when opening a trip with no photos",
    description:
      "Steps:\n\n1. Create a trip\n2. Skip adding photos\n3. Open it from the home screen\n\nThe app closes. It only happens on the first open.",
    status: "done",
    priority: 1,
    by: "priya",
    assignee: "maya",
    labels: ["bug"],
    age: 31,
    comments: [
      ["maya", "The cover image was read without checking that there is one. Fixed."],
      ["priya", "Confirmed on both platforms, thanks!"],
    ],
  },
  {
    project: "WEB",
    title: "Compress hero images",
    status: "done",
    priority: 3,
    by: "leo",
    assignee: "leo",
    labels: ["performance"],
    age: 27,
  },
  {
    project: "APP",
    title: "Support landscape on tablets",
    description: "Asked for twice this year. Revisit if more people ask.",
    status: "canceled",
    priority: 4,
    by: "leo",
    labels: ["feature"],
    age: 26,
  },
  {
    ref: "offline",
    project: "APP",
    title: "Offline trips",
    description:
      "People lose signal exactly when they need their plans. Everything in a trip should open without a connection.\n\n**Done when**\n\n- [x] Itinerary opens offline\n- [ ] Tickets open offline\n- [ ] Edits made offline sync later",
    status: "in_progress",
    priority: 2,
    by: "maya",
    assignee: "you",
    labels: ["feature"],
    age: 24,
    due: 12,
    comments: [
      ["priya", "Tickets are the part people ask support about. Could those go first?"],
      ["maya", "Agreed. Split into sub-issues, tickets are next."],
    ],
  },
  {
    project: "APP",
    title: "Store the itinerary on the device",
    status: "done",
    priority: 2,
    by: "maya",
    assignee: "maya",
    labels: ["feature"],
    age: 23,
    parent: "offline",
  },
  {
    project: "APP",
    title: "Save tickets for offline use",
    description: "PDF and wallet passes. Keep them until a week after the trip ends.",
    status: "in_progress",
    priority: 2,
    by: "maya",
    assignee: "you",
    labels: ["feature"],
    age: 23,
    due: 3,
    parent: "offline",
  },
  {
    project: "APP",
    title: "Sync edits made offline",
    description: "If two people changed the same field, the later edit wins. Say so in the app.",
    status: "todo",
    priority: 3,
    by: "maya",
    assignee: "leo",
    labels: ["feature"],
    age: 22,
    parent: "offline",
  },
  {
    project: "WEB",
    title: "Write the help page on sharing a trip",
    status: "done",
    priority: 4,
    by: "priya",
    assignee: "priya",
    labels: ["docs"],
    age: 20,
  },
  {
    ref: "pricing",
    project: "WEB",
    title: "Redesign the pricing page",
    description:
      "Three plans is one too many, and the comparison table doesn't fit on a phone.\n\nGoal: someone can pick a plan without scrolling twice.",
    status: "in_progress",
    priority: 2,
    by: "priya",
    assignee: "priya",
    labels: ["design"],
    age: 17,
    due: 6,
    comments: [
      ["priya", "First draft: two plans, no table."],
      ["leo", "Much clearer. Keep the yearly toggle, people look for it."],
    ],
  },
  {
    project: "WEB",
    title: "Agree on the two plans and their limits",
    status: "in_progress",
    priority: 1,
    by: "leo",
    assignee: "maya",
    age: 14,
    due: 1,
    blocks: "pricing",
  },
  {
    project: "APP",
    title: "Trip list stutters with more than 50 trips",
    description: "Every cover image loads at once. Load only the ones on screen.",
    status: "todo",
    priority: 2,
    by: "leo",
    assignee: "you",
    labels: ["bug", "performance"],
    age: 13,
  },
  {
    project: "APP",
    title: "Screen reader skips the day headings",
    status: "todo",
    priority: 2,
    by: "priya",
    assignee: "maya",
    labels: ["bug", "accessibility"],
    age: 12,
    due: 9,
  },
  {
    project: "WEB",
    title: "Dark mode for the help center",
    status: "backlog",
    priority: 4,
    by: "leo",
    labels: ["design"],
    age: 11,
  },
  {
    project: "APP",
    title: "Wrong time zone on overnight flights",
    description:
      "A flight leaving at 23:40 and landing at 06:15 shows both times in the departure zone.",
    status: "in_progress",
    priority: 1,
    by: "priya",
    assignee: "leo",
    labels: ["bug"],
    age: 9,
    due: 0,
    comments: [
      ["leo", "Found it: the arrival airport's zone is dropped on import."],
      ["priya", "Two more reports today, so this should go out as soon as it's ready."],
    ],
  },
  {
    project: "APP",
    title: "Export a trip to the phone's calendar",
    status: "backlog",
    priority: 3,
    by: "maya",
    labels: ["feature"],
    age: 8,
  },
  {
    project: "APP",
    title: "Split costs between travelers",
    description: "Start small: who paid, who owes, no payments in the app.",
    status: "backlog",
    priority: 3,
    by: "priya",
    labels: ["feature"],
    age: 7,
    comments: [["maya", "The most requested thing in the last survey."]],
  },
  {
    project: "WEB",
    title: "Contrast too low on secondary buttons",
    status: "todo",
    priority: 3,
    by: "maya",
    assignee: "priya",
    labels: ["accessibility", "design"],
    age: 6,
  },
  {
    project: "WEB",
    title: "Sign-up form loses its text on an error",
    status: "todo",
    priority: 2,
    by: "priya",
    assignee: "you",
    labels: ["bug"],
    age: 4,
    due: 4,
  },
  {
    project: "APP",
    title: "Show the gate number on the lock screen",
    status: "backlog",
    by: "leo",
    labels: ["feature"],
    age: 3,
  },
  {
    project: "WEB",
    title: "Page about how we handle personal data",
    status: "backlog",
    priority: 3,
    by: "maya",
    labels: ["docs"],
    age: 2,
  },
  {
    project: "APP",
    title: "Duplicate notification when a flight is delayed",
    status: "todo",
    by: "priya",
    labels: ["bug"],
    age: 1,
  },
  {
    project: "APP",
    title: "👋 Start here: try quollo",
    description:
      "This is the real app with made-up issues. Only you can see it, so change anything you like.\n\n- [ ] Open the **Board** and drag a card to another column\n- [ ] Press `C` to create an issue\n- [ ] Press `Ctrl K` or `⌘ K` to search\n- [ ] Change this issue's status, priority or labels on the right\n- [ ] Leave a comment below\n- [ ] Open this page in a second tab and watch your changes appear there\n\nLike it? **Sign in** at the top to get your own workspace. It's free.",
    // Urgent, newest and in progress: the first row of the list.
    status: "in_progress",
    priority: 1,
    by: "maya",
    assignee: "you",
    age: 0,
    comments: [["maya", "Welcome! Reply here to see how comments work."]],
  },
];

/** Fills an empty workspace through the same service calls the app makes. */
export function seedDemo(db: DrizzleSqliteDODatabase<typeof schema>, today = Date.now()) {
  let clock = today - 40 * DAY_MS;
  const svc = new WorkspaceService(db, { now: () => clock });
  for (const p of Object.values(PEOPLE)) svc.ensureMember(p);
  const projects = new Map<string, string>();
  for (const [key, name] of Object.entries(PROJECTS))
    projects.set(key, svc.createProject(DEMO_ACTOR, { key, name }).project.id);
  const labels = new Map<string, string>();
  for (const [name, color] of Object.entries(LABELS))
    labels.set(name, svc.createLabel(DEMO_ACTOR, { name, color }).label.id);

  const refs = new Map<string, string>();
  for (const i of ISSUES) {
    // The newest were filed some hours ago too, which leaves room for their comments.
    clock = today - i.age * DAY_MS - 6 * HOUR_MS;
    const { issue } = svc.createIssue(PEOPLE[i.by], {
      projectId: projects.get(i.project),
      title: i.title,
      description: i.description,
      status: i.status,
      priority: i.priority,
      assigneeId: i.assignee && PEOPLE[i.assignee].userId,
      parentId: i.parent && refs.get(i.parent),
      dueDate:
        i.due === undefined
          ? undefined
          : new Date(today + i.due * DAY_MS).toISOString().slice(0, 10),
      labelIds: i.labels?.map((l) => labels.get(l)),
    });
    if (i.ref) refs.set(i.ref, issue.id);
    if (i.blocks)
      svc.addRelation(PEOPLE[i.by], {
        fromId: issue.id,
        toId: refs.get(i.blocks),
        type: "blocks",
      });
    for (const [author, body] of i.comments ?? []) {
      clock += 2 * HOUR_MS;
      svc.addComment(PEOPLE[author], { issueId: issue.id, body });
    }
  }
}
