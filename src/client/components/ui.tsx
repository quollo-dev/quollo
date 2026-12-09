import type { ComponentProps, ReactNode } from "react";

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

type ButtonProps = ComponentProps<"button"> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
};

export function Button({ className, variant = "secondary", size = "md", ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium transition-colors outline-none",
        "focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-40",
        size === "sm" ? "h-7 px-2 text-xs" : "h-8 px-3 text-[13px]",
        variant === "primary" && "bg-accent text-white shadow-sm hover:bg-accent-hover",
        variant === "secondary" && "border border-line bg-raised text-fg hover:bg-hover",
        variant === "ghost" && "text-muted hover:bg-hover hover:text-fg",
        variant === "danger" && "bg-red-600 text-white hover:bg-red-500",
        className,
      )}
    />
  );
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

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-line bg-raised px-1 font-sans text-[10px] font-medium text-muted">
      {children}
    </kbd>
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
