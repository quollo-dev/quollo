import { Check, Copy } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** The OS, for shortcut hints. Handlers accept Meta or Ctrl, so only the label differs. */
export const platform: "mac" | "windows" | "linux" = (() => {
  if (typeof navigator === "undefined") return "linux";
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const p = `${nav.userAgentData?.platform ?? ""} ${nav.platform ?? ""} ${nav.userAgent}`;
  if (/Mac|iPhone|iPad|iPod/i.test(p)) return "mac";
  if (/Win/i.test(p)) return "windows";
  return "linux";
})();

/** The primary shortcut modifier: ⌘ on macOS, Ctrl on Windows and Linux. */
export const MOD = platform === "mac" ? "⌘" : "Ctrl";
/** A modifier chord as one label: "⌘K" on macOS, "Ctrl K" elsewhere. */
export const chord = (key: string) => (platform === "mac" ? `${MOD}${key}` : `${MOD} ${key}`);

type ButtonLook = {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
};

/** A button's look, for links that act as one. */
export const buttonClass = (
  variant: ButtonLook["variant"] = "secondary",
  size: ButtonLook["size"] = "md",
) =>
  cx(
    "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium transition-colors outline-none",
    "focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-40",
    size === "sm" ? "h-7 px-2 text-xs max-md:h-8 max-md:px-3" : "h-8 px-3 text-[13px]",
    variant === "primary" && "bg-accent text-white shadow-sm hover:bg-accent-hover",
    variant === "secondary" && "border border-line bg-raised text-fg hover:bg-hover",
    variant === "ghost" && "text-muted hover:bg-hover hover:text-fg",
    variant === "danger" && "bg-red-600 text-white hover:bg-red-500",
  );

export function Button({
  className,
  variant,
  size,
  ...props
}: ComponentProps<"button"> & ButtonLook) {
  return <button type="button" {...props} className={cx(buttonClass(variant, size), className)} />;
}

export function Input({ className, ...props }: ComponentProps<"input">) {
  return (
    <input
      {...props}
      className={cx(
        "h-8 w-full rounded-md border border-line bg-transparent px-2.5 text-[13px] text-fg outline-none",
        "placeholder:text-faint focus:border-accent/70 focus:ring-2 focus:ring-accent/20",
        className,
      )}
    />
  );
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      {...props}
      className={cx(
        "w-full rounded-md border border-line bg-transparent px-2.5 py-2 text-[13px] text-fg outline-none",
        "placeholder:text-faint focus:border-accent/70 focus:ring-2 focus:ring-accent/20",
        className,
      )}
    />
  );
}

/** An on/off switch. Goes inside a `<label>`, which names it and makes its text clickable. */
export function Toggle(props: { checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <span className="relative inline-flex shrink-0">
      <input
        type="checkbox"
        role="switch"
        className="peer sr-only"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span
        className={cx(
          "relative h-4 w-7 rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-accent/60",
          props.checked ? "bg-accent" : "bg-line",
        )}
      >
        <span
          className={cx(
            "absolute top-0.5 size-3 rounded-full bg-white transition-all",
            props.checked ? "left-3.5" : "left-0.5",
          )}
        />
      </span>
    </span>
  );
}

/** A key, in a shortcut hint. Not on phones, which have no keyboard to press it on. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-line bg-raised px-1 font-sans text-[10px] font-medium text-muted max-md:hidden">
      {children}
    </kbd>
  );
}

/** Copies `value`; `copied` stays true for a moment after. */
export function useCopy(value: string) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return { copied, copy };
}

export function CopyButton({ value, title }: { value: string; title: string }) {
  const { copied, copy } = useCopy(value);
  return (
    <button
      type="button"
      title={title}
      className="shrink-0 rounded p-1 text-faint hover:bg-hover hover:text-fg"
      onClick={copy}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

const AVATAR_COLORS = [
  "#6366f1",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#ec4899",
  "#8b5cf6",
  "#14b8a6",
];

export function Avatar({ name, size = 18 }: { name?: string | null; size?: number }) {
  if (!name) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-faint"
        style={{ width: size, height: size }}
      />
    );
  }
  let hash = 7;
  for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <span
      title={name}
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white uppercase"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.45,
        background: AVATAR_COLORS[hash % AVATAR_COLORS.length],
      }}
    >
      {name.slice(0, 1)}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cx(
        "inline-block size-3.5 animate-spin rounded-full border-2 border-faint border-t-transparent",
        className,
      )}
    />
  );
}

/** Relative "3d", "5h", "now" style time used in rows. */
export function timeAgo(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** How long from `now` until `ms`: "45m", "12h", "7d". */
export function timeLeft(ms: number, now: number): string {
  const minutes = Math.max(0, Math.ceil((ms - now) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes <= 48 * 60) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

export function formatDue(date: string): { label: string; overdue: boolean } {
  const d = new Date(`${date}T00:00:00`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((d.getTime() - today.getTime()) / 86400000);
  const label =
    days === 0
      ? "Today"
      : days === 1
        ? "Tomorrow"
        : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return { label, overdue: days < 0 };
}
