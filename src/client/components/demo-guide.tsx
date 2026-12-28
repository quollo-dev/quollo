import { Link, useNavigate } from "@tanstack/react-router";
import { Check, ChevronRight, Circle, X } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { usePhone } from "../lib/use-phone";
import { useWorkspace } from "../sync/use-workspace";
import type { WorkspaceSync } from "../sync/workspace-sync";
import { Kbd, buttonClass, chord, cx } from "./ui";

/**
 * The demo's "Try it" list. It never opens anything by itself: steps tick off as the visitor uses
 * the app, in any order, and clicking one takes them to where it is done.
 */

type StepId = "move" | "create" | "search" | "comment" | "live";
type Step = { id: StepId; label: string; keys?: string; wideOnly?: boolean };

const STEPS: Step[] = [
  { id: "move", label: "Move an issue" },
  { id: "create", label: "Create an issue", keys: "C" },
  { id: "search", label: "Search for anything", keys: chord("K") },
  { id: "comment", label: "Leave a comment" },
  // A phone shows one tab at a time, so there is nothing to watch.
  { id: "live", label: "See it update live", wideOnly: true },
];

// ---------- progress, kept in this browser ----------

/** Holds for later demos too: someone who closed the guide doesn't want the next one either. */
const DISMISSED_KEY = "quollo:demo-guide-dismissed";
/** `{ workspaceId, done }` of the latest demo, so a new one starts over. */
const PROGRESS_KEY = "quollo:demo-guide";

const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

/** "storage" fires for the other tabs, which the guide itself sends people to. */
function subscribe(fn: () => void) {
  listeners.add(fn);
  window.addEventListener("storage", fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", fn);
  };
}

function parseDone(raw: string | null, workspaceId: string): StepId[] {
  try {
    const saved = JSON.parse(raw ?? "null") as { workspaceId: string; done: StepId[] } | null;
    return saved?.workspaceId === workspaceId && Array.isArray(saved.done) ? saved.done : [];
  } catch {
    return [];
  }
}

function tick(workspaceId: string, step: StepId) {
  const done = parseDone(localStorage.getItem(PROGRESS_KEY), workspaceId);
  if (done.includes(step)) return;
  localStorage.setItem(PROGRESS_KEY, JSON.stringify({ workspaceId, done: [...done, step] }));
  emit();
}

const isDismissed = () => localStorage.getItem(DISMISSED_KEY) !== null;

export const useGuideDismissed = () => useSyncExternalStore(subscribe, isDismissed);

export function setGuideDismissed(dismissed: boolean) {
  if (dismissed) localStorage.setItem(DISMISSED_KEY, "1");
  else localStorage.removeItem(DISMISSED_KEY);
  emit();
}

/**
 * Ticks steps off from the synced rows, so it doesn't matter where in the app they were done. No
 * sample issue or comment is by the visitor: loading the demo ticks nothing.
 */
export function useDemoGuideProgress(
  sync: WorkspaceSync,
  meId: string,
  { demo, searching }: { demo: boolean; searching: boolean },
) {
  const { workspaceId } = sync;
  useEffect(() => {
    if (!demo) return;
    // Rows already in place count as seen. Otherwise the first change to each arrives as an
    // insert with no previous value, and a move would not tick.
    const options = { includeInitialState: false };
    const issues = sync.issues.subscribeChanges((changes) => {
      for (const { type, value, previousValue } of changes) {
        if (type === "insert" && value.createdBy === meId) tick(workspaceId, "create");
        if (type === "update" && previousValue && previousValue.status !== value.status)
          tick(workspaceId, "move");
      }
    }, options);
    const comments = sync.comments.subscribeChanges((changes) => {
      if (changes.some((c) => c.type === "insert" && c.value.authorId === meId))
        tick(workspaceId, "comment");
    }, options);
    return () => {
      issues.unsubscribe();
      comments.unsubscribe();
    };
  }, [demo, sync, workspaceId, meId]);

  useEffect(() => {
    if (demo && searching) tick(workspaceId, "search");
  }, [demo, searching, workspaceId]);
}

// ---------- the list ----------

/** The steps for this screen, or null when there is no guide to show. */
function useGuide() {
  const { sync, workspace, me, demo, openCreate, openPalette } = useWorkspace();
  const navigate = useNavigate();
  const phone = usePhone();
  const dismissed = useGuideDismissed();
  const raw = useSyncExternalStore(subscribe, () => localStorage.getItem(PROGRESS_KEY));
  if (!demo || dismissed) return null;

  const done = parseDone(raw, workspace.workspaceId);
  const steps = STEPS.filter((s) => !phone || !s.wideOnly).map((s) => ({
    ...s,
    done: done.includes(s.id),
  }));
  const params = { ws: workspace.slug };

  const start = (step: StepId) => {
    switch (step) {
      case "move":
        return void navigate({ to: "/$ws", params, search: { view: "board" } });
      case "create":
        return openCreate();
      case "search":
        return openPalette();
      case "comment": {
        // The newest sample issue of theirs is "Start here", unless they deleted it.
        const newest = sync.issues.toArray
          .filter((i) => i.assigneeId === me.id && i.createdBy !== me.id)
          .toSorted((a, b) => b.createdAt - a.createdAt)[0];
        return void (newest
          ? navigate({ to: "/$ws/issue/$key", params: { ...params, key: newest.key } })
          : navigate({ to: "/$ws", params }));
      }
      case "live":
        window.open(`/${workspace.slug}?view=board`, "_blank", "noopener");
        return tick(workspace.workspaceId, "live");
    }
  };

  return { steps, start, count: steps.filter((s) => s.done).length };
}

/**
 * In the sidebar, where it covers nothing. Phones get `DemoGuideBar`. Hidden in a short window
 * (a phone held sideways), where it would leave no room for the navigation.
 */
export function DemoGuideCard() {
  const guide = useGuide();
  if (!guide) return null;
  const { steps, start, count } = guide;
  const finished = count === steps.length;
  return (
    <section
      aria-label="Try the demo"
      className="flex shrink-0 flex-col rounded-lg border border-line bg-raised p-1.5 text-[13px] max-md:hidden [@media(height<32rem)]:hidden"
    >
      <div className="flex items-center gap-2 pl-1.5">
        <h2 className="flex-1 font-medium">{finished ? "That's quollo" : "Try it"}</h2>
        {!finished && (
          <span className="text-xs text-faint">
            {count}/{steps.length}
          </span>
        )}
        <DismissButton />
      </div>
      {finished ? (
        <div className="flex flex-col items-start gap-2.5 px-1.5 pb-1.5">
          <p className="text-muted">Get your own workspace and connect your agent, free.</p>
          <SignInLink />
        </div>
      ) : (
        <ul>
          {steps.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => start(s.id)}
                className="flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-muted hover:bg-hover hover:text-fg"
              >
                {s.done ? (
                  <Check className="size-3.5 shrink-0 text-accent" />
                ) : (
                  <Circle className="size-3.5 shrink-0 text-faint" />
                )}
                <span className={cx("flex-1 truncate", s.done && "text-faint line-through")}>
                  {s.label}
                </span>
                {s.done && <span className="sr-only">(done)</span>}
                {s.keys && !s.done && <Kbd>{s.keys}</Kbd>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Phones only: the next step, in one line above the tab bar. */
export function DemoGuideBar() {
  const guide = useGuide();
  if (!guide) return null;
  const { steps, start, count } = guide;
  const next = steps.find((s) => !s.done);
  return (
    <section
      aria-label="Try the demo"
      className="flex shrink-0 items-center gap-2 border-t border-line bg-raised pr-2 pl-4 text-[13px] md:hidden"
    >
      {next ? (
        <button
          type="button"
          onClick={() => start(next.id)}
          className="flex h-11 min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <span className="text-muted">Try it:</span>
          <span className="truncate font-medium">{next.label}</span>
          <ChevronRight className="size-3.5 shrink-0 text-faint" />
          <span className="ml-auto text-xs text-faint">
            {count}/{steps.length}
          </span>
        </button>
      ) : (
        <>
          <p className="flex min-h-11 flex-1 items-center py-1.5">
            That's quollo. Get your own workspace, free.
          </p>
          <SignInLink />
        </>
      )}
      <DismissButton />
    </section>
  );
}

function SignInLink() {
  return (
    <Link to="/" search={{ pick: true }} className={buttonClass("primary", "sm")}>
      Sign in
    </Link>
  );
}

function DismissButton() {
  return (
    <button
      type="button"
      aria-label="Hide the guide"
      title="Hide"
      onClick={() => setGuideDismissed(true)}
      className="shrink-0 rounded p-1 text-faint max-md:p-2 hover:bg-hover hover:text-fg"
    >
      <X className="size-3.5 max-md:size-4" />
    </button>
  );
}
