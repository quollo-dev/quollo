import { Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "../toast";
import { cx } from "../ui";

/** One block of the settings page: a heading, an optional action, and a card of rows. */
export function Section(props: {
  title: string;
  hint?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex min-h-7 items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13px] font-semibold">{props.title}</h2>
          {props.hint && <p className="text-[12px] text-muted">{props.hint}</p>}
        </div>
        {props.action}
      </div>
      <div className="overflow-hidden rounded-lg border border-line bg-raised">
        {props.children}
      </div>
    </section>
  );
}

export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        "flex min-h-11 items-center gap-3 border-b border-line px-3 py-1.5 text-[13px] last:border-b-0 max-md:min-h-13 max-md:text-[15px]",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="px-3 py-3 text-[13px] text-muted">{children}</p>;
}

/** A name edited in place: Enter or leaving the field saves, Escape puts it back. */
export function EditableName(props: {
  value: string;
  label: string;
  maxLength: number;
  onSave: (name: string) => unknown;
}) {
  // Null while not being edited, so a rename made elsewhere shows.
  const [draft, setDraft] = useState<string | null>(null);
  const save = async () => {
    const name = draft?.trim();
    if (name && name !== props.value) await props.onSave(name);
    // Unless they came back and typed on while it was saving.
    setDraft((current) => (current === draft ? null : current));
  };
  return (
    <input
      aria-label={props.label}
      value={draft ?? props.value}
      maxLength={props.maxLength}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        // Enter that picks an IME suggestion is still typing.
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
        if (e.key === "Escape") setDraft(null);
      }}
      className={cx(
        "-ml-2 h-7 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-[13px] text-fg outline-none",
        "hover:border-line focus:border-accent/70 focus:ring-2 focus:ring-accent/20",
      )}
    />
  );
}

export function DeleteButton({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className="shrink-0 rounded p-1.5 text-faint max-md:-mr-1.5 max-md:p-2.5 hover:bg-hover hover:text-red-500"
    >
      <Trash2 className="size-3.5" />
    </button>
  );
}

/** Runs a change; a failure becomes a toast. True when it went through. */
export async function attempt(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (e) {
    toast((e as Error).message, "error");
    return false;
  }
}
