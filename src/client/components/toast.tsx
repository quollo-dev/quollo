import { X } from "lucide-react";
import { useSyncExternalStore } from "react";
import { cx } from "./ui";

type Toast = { id: number; message: string; tone: "error" | "info" };

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export function toast(message: string, tone: Toast["tone"] = "info") {
  const t = { id: nextId++, message, tone };
  toasts = [...toasts, t];
  emit();
  setTimeout(() => dismiss(t.id), tone === "error" ? 6000 : 3000);
}

function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

/** Reports a failed optimistic write; the row itself has already been rolled back by TanStack DB. */
export function reportFailure(tx: { when(state: "settled"): Promise<unknown> }) {
  tx.when("settled").catch((e: unknown) =>
    toast((e as Error | undefined)?.message ?? "Change was rejected", "error"),
  );
}

export function Toaster() {
  const list = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => toasts,
  );
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-80 flex-col gap-2 max-md:bottom-[calc(4.25rem+env(safe-area-inset-bottom))] max-md:left-4 max-md:w-auto">
      {list.map((t) => (
        <div
          key={t.id}
          className={cx(
            "pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[13px] shadow-lg animate-in",
            t.tone === "error"
              ? "border-red-500/40 bg-red-950/90 text-red-100"
              : "border-line bg-raised text-fg",
          )}
        >
          <span className="flex-1">{t.message}</span>
          <button type="button" className="text-faint hover:text-fg" onClick={() => dismiss(t.id)}>
            <X className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
