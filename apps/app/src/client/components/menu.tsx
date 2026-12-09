import { Check, Plus } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cx } from "./ui";

export type MenuItem<V> = { value: V; label: string; icon?: ReactNode; hint?: string };

type MenuOptions<V> = {
  items: MenuItem<V>[];
  value?: V;
  /** Multi-select: picking toggles, the menu stays open, and every value in `values` is checked. */
  multi?: boolean;
  values?: V[];
  onSelect: (value: V) => void;
  /** Offers "<createLabel> '<query>'" when no item matches the query exactly. */
  onCreate?: (query: string) => void;
  createLabel?: string;
  placeholder?: string;
  align?: "start" | "end";
};

/**
 * A searchable popover menu (Linear's property pickers): type to filter, arrows to move, Enter to pick.
 * Renders in a portal so it is never clipped by scrolling rows.
 */
export function Menu<V>(
  props: MenuOptions<V> & {
    trigger: (open: () => void) => ReactNode;
    disabled?: boolean;
  },
) {
  // A callback ref in state, not useRef: `open` is handed to `trigger` during render.
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const open = () => {
    if (!props.disabled && anchor) setRect(anchor.getBoundingClientRect());
  };
  return (
    <>
      <span ref={setAnchor} className="inline-flex" onClick={(e) => e.stopPropagation()}>
        {props.trigger(open)}
      </span>
      {rect &&
        createPortal(
          <MenuPanel {...props} rect={rect} onClose={() => setRect(null)} />,
          document.body,
        )}
    </>
  );
}

/** Places a popover under `rect` (or above it, when there is no room below), inside the window. */
export function usePlaceBelow(
  panel: RefObject<HTMLElement | null>,
  rect: DOMRect,
  align: "start" | "end" | undefined,
  setPos: (pos: { top: number; left: number }) => void,
) {
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = align === "end" ? rect.right - w : rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    let top = rect.bottom + 4;
    if (top + h > window.innerHeight - 8) top = Math.max(8, rect.top - h - 4);
    setPos({ top, left });
  }, [panel, rect, align, setPos]);
}

/** Calls `onClose` on a mousedown outside every one of `panels`. */
export function useOutsideClose(panels: RefObject<HTMLElement | null>[], onClose: () => void) {
  const close = useEffectEvent(onClose);
  const inside = useEffectEvent((target: Node) => panels.some((p) => p.current?.contains(target)));
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!inside(e.target as Node)) close();
    };
    // Deferred, so the click that opened the popover doesn't close it.
    const t = setTimeout(() => document.addEventListener("mousedown", onDown));
    return () => {
      clearTimeout(t);
      document.removeEventListener("mousedown", onDown);
    };
  }, []);
}

export function MenuPanel<V>(
  props: MenuOptions<V> & {
    rect: DOMRect;
    onClose: () => void;
  },
) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: props.rect.bottom + 4, left: props.rect.left });
  const q = query.trim().toLowerCase();
  const items = props.items.filter((i) => i.label.toLowerCase().includes(q));
  const canCreate =
    !!props.onCreate && q !== "" && !props.items.some((i) => i.label.toLowerCase() === q);
  const count = items.length + (canCreate ? 1 : 0);
  const isChecked = (v: V) => (props.multi ? !!props.values?.includes(v) : props.value === v);

  usePlaceBelow(panel, props.rect, props.align, setPos);
  useOutsideClose([panel], props.onClose);

  const create = () => {
    props.onCreate?.(query.trim());
    setQuery("");
    setActive(0);
    if (!props.multi) props.onClose();
  };

  const pick = (index: number) => {
    if (canCreate && index === items.length) return create();
    const item = items[index];
    if (!item) return;
    props.onSelect(item.value);
    if (!props.multi) props.onClose();
  };

  return (
    <div
      ref={panel}
      className="fixed z-50 w-56 overflow-hidden rounded-lg border border-line bg-raised shadow-xl shadow-black/30 animate-in"
      style={pos}
      onClick={(e) => e.stopPropagation()}
    >
      <input
        autoFocus
        className="h-9 w-full border-b border-line bg-transparent px-3 text-[13px] outline-none placeholder:text-faint"
        placeholder={props.placeholder ?? "Filter…"}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, count - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(active);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            props.onClose();
          }
        }}
      />
      <ul className="max-h-72 overflow-y-auto p-1">
        {items.map((item, i) => (
          <li key={String(item.value)}>
            <button
              type="button"
              className={cx(
                "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px]",
                i === active ? "bg-hover text-fg" : "text-muted",
              )}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(i)}
            >
              {item.icon}
              <span className="flex-1 truncate text-fg">{item.label}</span>
              {item.hint && <span className="text-xs text-faint">{item.hint}</span>}
              {isChecked(item.value) && <Check className="size-3.5 text-muted" />}
            </button>
          </li>
        ))}
        {canCreate && (
          <li>
            <button
              type="button"
              className={cx(
                "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px]",
                active === items.length ? "bg-hover text-fg" : "text-muted",
              )}
              onMouseEnter={() => setActive(items.length)}
              onClick={create}
            >
              <Plus className="size-3.5" />
              <span className="flex-1 truncate">
                {props.createLabel ?? "Create"} “{query.trim()}”
              </span>
            </button>
          </li>
        )}
        {count === 0 && <li className="px-2 py-2 text-xs text-faint">No matches</li>}
      </ul>
    </div>
  );
}
