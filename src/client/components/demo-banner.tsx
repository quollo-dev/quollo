import { Link } from "@tanstack/react-router";
import { setGuideDismissed, useGuideDismissed } from "./demo-guide";
import { Button, buttonClass, cx } from "./ui";

/** The strip above a demo: what this is, and the way to a real workspace. */
export function DemoBanner() {
  const guideDismissed = useGuideDismissed();
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-1.5 text-[13px]">
      <p className="min-w-0 flex-1 truncate max-md:whitespace-normal">
        <span className="font-medium">You're in a demo.</span>{" "}
        <span className="text-muted">
          Change anything you like. It's private to you and deleted after 24 hours.
        </span>
      </p>
      {guideDismissed && (
        <Button
          variant="ghost"
          size="sm"
          // Not where the guide itself is hidden (see `DemoGuideCard`): it would do nothing.
          className="md:[@media(height<32rem)]:hidden"
          onClick={() => setGuideDismissed(false)}
        >
          Show guide
        </Button>
      )}
      <Link
        to="/"
        search={{ pick: true }}
        className={cx(buttonClass("primary", "sm"), "rounded-full! px-3")}
      >
        Sign in
      </Link>
    </div>
  );
}
