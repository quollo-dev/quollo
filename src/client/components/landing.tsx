import { Link } from "@tanstack/react-router";
import { DEMO_SLUG } from "../../shared/model";
import { buttonClass, cx } from "./ui";

const POINTS = [
  ["Just the essentials", "Status, priority, assignee, due date, labels and subtasks."],
  ["Live", "List and board views that update as people work. No refresh."],
  ["Built for agents", "Claude, Codex and others can work your issues over MCP."],
  ["Easy to move to", "Your agent imports your issues from Linear or Jira."],
] as const;

/** What a signed-out visitor sees first. */
export function Landing() {
  return (
    <div className="flex min-h-full items-center justify-center bg-panel px-6 py-12">
      <main className="flex w-full max-w-xl flex-col gap-8">
        {/* The mark's highlights are the paper showing through, so on dark it sits on a paper tile. */}
        <img
          src="/mark-light.svg"
          alt="quollo"
          className="size-20 dark:rounded-2xl dark:bg-[#F5F3EF] dark:p-1.5"
        />
        <div className="flex flex-col gap-3">
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            The no bullshit, minimal Jira/Linear replacement
          </h1>
          <p className="text-[15px] text-muted">Free, hosted and open source.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* No preload: hovering would already create the demo. */}
          <Link
            to="/$ws"
            params={{ ws: DEMO_SLUG }}
            preload={false}
            className={cx(buttonClass("primary"), "h-10! px-5! text-sm!")}
          >
            Try the demo
          </Link>
          <Link
            to="/"
            search={{ pick: true }}
            className={cx(buttonClass(), "h-10! px-5! text-sm!")}
          >
            Sign in
          </Link>
        </div>
        <dl className="grid gap-x-8 gap-y-5 border-t border-line pt-8 sm:grid-cols-2">
          {POINTS.map(([title, text]) => (
            <div key={title} className="flex flex-col gap-0.5 text-sm">
              <dt className="font-medium">{title}</dt>
              <dd className="text-muted">{text}</dd>
            </div>
          ))}
        </dl>
        <a
          href="https://github.com/quollo-dev/quollo"
          className="self-start text-[13px] text-muted hover:text-fg hover:underline"
        >
          Source on GitHub
        </a>
      </main>
    </div>
  );
}
