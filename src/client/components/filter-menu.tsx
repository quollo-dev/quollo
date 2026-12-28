import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { focusOpensKeyboard, usePhone } from "../lib/use-phone";
import { SheetBackdrop, popoverClass, useOutsideClose, usePlaceBelow } from "./menu";
import { cx } from "./ui";

export type FilterValue = { value: string; label: string; icon?: ReactNode };

/** One filterable property: its values, which of them are selected, and how to toggle one. */
export type FilterField = {
  key: string;
  label: string;
  icon: ReactNode;
  values: FilterValue[];
  selected: string[];
  toggle: (value: string) => void;
};

type Point = { x: number; y: number };

/** How long the pointer may stay in the safe triangle before hovered rows count again. */
const GRACE_MS = 400;

/**
 * Linear-style filter menu: the first level lists fields, and hovering (or clicking, or →) a field
 * opens its values beside it, to tick several. Typing at the first level searches every value.
 *
 * Moving diagonally from a field toward its open submenu crosses other fields; a "safe triangle"
 * from the pointer to the submenu's near edge keeps those from stealing the submenu meanwhile.
 *
 * A phone has no room for two levels side by side: there the values replace the fields.
 */
export function FilterMenu(props: {
  fields: FilterField[];
  trigger: (open: () => void) => ReactNode;
  align?: "start" | "end";
}) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  return (
    <>
      <span ref={setAnchor} className="inline-flex">
        {props.trigger(() => anchor && setRect(anchor.getBoundingClientRect()))}
      </span>
      {rect &&
        createPortal(
          <RootPanel
            fields={props.fields}
            rect={rect}
            align={props.align}
            onClose={() => setRect(null)}
          />,
          document.body,
        )}
    </>
  );
}

/** One field's values on their own, anchored under `trigger`: what a filter chip opens. */
export function FilterFieldMenu(props: {
  field: FilterField;
  trigger: (open: () => void) => ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  return (
    <>
      <span ref={setAnchor} className="inline-flex">
        {props.trigger(() => anchor && setRect(anchor.getBoundingClientRect()))}
      </span>
      {rect &&
        createPortal(
          <StandaloneValues
            field={props.field}
            rect={rect}
            panel={panel}
            pos={pos}
            setPos={setPos}
            onClose={() => setRect(null)}
          />,
          document.body,
        )}
    </>
  );
}

function StandaloneValues(props: {
  field: FilterField;
  rect: DOMRect;
  panel: RefObject<HTMLDivElement | null>;
  pos: { top: number; left: number } | null;
  setPos: (p: { top: number; left: number }) => void;
  onClose: () => void;
}) {
  usePlaceBelow(props.panel, props.rect, "start", props.setPos);
  useOutsideClose([props.panel], props.onClose);
  return (
    <>
      <SheetBackdrop onClose={props.onClose} />
      <ValuesPanel
        panelRef={props.panel}
        field={props.field}
        style={props.pos ?? { top: props.rect.bottom + 4, left: props.rect.left }}
        autoFocus
        onBack={props.onClose}
        onClose={props.onClose}
      />
    </>
  );
}

type Entry =
  | { kind: "field"; field: FilterField }
  | { kind: "value"; field: FilterField; value: FilterValue };

function RootPanel(props: {
  fields: FilterField[];
  rect: DOMRect;
  align?: "start" | "end";
  onClose: () => void;
}) {
  const phone = usePhone();
  const panel = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState({ top: props.rect.bottom + 4, left: props.rect.left });
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(() => (focusOpensKeyboard() ? -1 : 0));
  /** The field whose submenu is open, and the row it hangs from. */
  const [open, setOpen] = useState<{ key: string; row: DOMRect; focus: boolean } | null>(null);
  const [subPos, setSubPos] = useState<{ top: number; left: number } | null>(null);
  const grace = useRef<{ poly: Point[]; until: number } | null>(null);
  const graceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  usePlaceBelow(panel, props.rect, props.align, setPos);
  useOutsideClose([panel, sub], props.onClose);
  useEffect(() => () => clearTimeout(graceTimer.current), []);

  const q = query.trim().toLowerCase();
  const entries: Entry[] = q
    ? [
        ...props.fields
          .filter((f) => f.label.toLowerCase().includes(q))
          .map((field) => ({ kind: "field" as const, field })),
        ...props.fields.flatMap((field) =>
          field.values
            .filter((v) => v.label.toLowerCase().includes(q))
            .map((value) => ({ kind: "value" as const, field, value })),
        ),
      ]
    : props.fields.map((field) => ({ kind: "field" as const, field }));
  const openField = props.fields.find((f) => f.key === open?.key);

  // Beside the panel, top-aligned with its row; on the left when the right has no room.
  useLayoutEffect(() => {
    const root = panel.current;
    const el = sub.current;
    // A sheet has its own place. Off a phone's width again (turned sideways), it needs one.
    if (phone || !open || !root || !el) return setSubPos(null);
    const r = root.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = r.right + 4;
    if (left + w > window.innerWidth - 8) left = r.left - w - 4;
    const top = Math.max(8, Math.min(open.row.top - 5, window.innerHeight - h - 8));
    setSubPos({ top, left: Math.max(8, left) });
  }, [open, phone]);

  const rowOf = (key: string) =>
    panel.current?.querySelector(`[data-field="${key}"]`)?.getBoundingClientRect();

  const openSub = (key: string, focus: boolean) => {
    const row = rowOf(key);
    if (row) setOpen({ key, row, focus });
  };

  const backToRoot = () => {
    setOpen(null);
    input.current?.focus();
  };

  const pick = (index: number, focus: boolean) => {
    const entry = entries[index];
    if (!entry) return;
    if (entry.kind === "field") openSub(entry.field.key, focus);
    else entry.field.toggle(entry.value.value);
  };

  const inGrace = (p: Point) => {
    const g = grace.current;
    if (!g) return false;
    if (Date.now() > g.until || !inPolygon(p, g.poly)) {
      grace.current = null;
      return false;
    }
    return true;
  };

  // Hover drives the first level: whichever row the pointer is over opens, unless the pointer
  // is on its way to the open submenu. Then the row it ends up on opens once the grace runs out.
  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    const target = (e.target as Element).closest<HTMLElement>("[data-index]");
    if (!target) return;
    const index = Number(target.dataset.index);
    clearTimeout(graceTimer.current);
    if (inGrace({ x: e.clientX, y: e.clientY })) {
      const g = grace.current!;
      graceTimer.current = setTimeout(() => hover(index), g.until - Date.now());
      return;
    }
    hover(index);
  };

  const hover = (index: number) => {
    grace.current = null;
    setActive(index);
    // Back from a submenu: typing searches the first level again.
    if (document.activeElement !== input.current) input.current?.focus({ preventScroll: true });
    const entry = entries[index];
    if (entry?.kind === "field") {
      // On a phone's width the values replace the fields, so there only a click opens them.
      if (!phone && entry.field.key !== open?.key) openSub(entry.field.key, false);
    } else setOpen(null);
  };

  // Leaving the open field's row toward its submenu: the triangle from here to the submenu's
  // near edge is safe ground for the next moments.
  const onRowLeave = (e: PointerEvent, key: string) => {
    if (e.pointerType !== "mouse" || key !== open?.key || !sub.current) return;
    const s = sub.current.getBoundingClientRect();
    const toRight = s.left >= e.clientX;
    const edge = toRight ? s.left : s.right;
    // Nudged back a little, so the exit point itself sits inside the triangle.
    const from = { x: e.clientX + (toRight ? -4 : 4), y: e.clientY };
    grace.current = {
      poly: [from, { x: edge, y: s.top - 4 }, { x: edge, y: s.bottom + 4 }],
      until: Date.now() + GRACE_MS,
    };
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, entries.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter" || (e.key === "ArrowRight" && entries[active]?.kind === "field")) {
      e.preventDefault();
      pick(active, true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (open) setOpen(null);
      else props.onClose();
    }
  };

  return (
    <>
      <SheetBackdrop onClose={props.onClose} />
      {!(phone && openField) && (
        <div
          ref={panel}
          className={cx(popoverClass, "w-56")}
          style={pos}
          onClick={(e) => e.stopPropagation()}
        >
          <input
            ref={input}
            autoFocus={!focusOpensKeyboard()}
            className="h-9 w-full border-b border-line bg-transparent px-3 text-[13px] outline-none placeholder:text-faint"
            placeholder="Filter…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
              setOpen(null);
            }}
            onKeyDown={onKeyDown}
          />
          <ul className="max-h-80 overflow-y-auto p-1" onPointerMove={onPointerMove}>
            {entries.map((entry, i) => {
              const isOpen = entry.kind === "field" && entry.field.key === open?.key;
              return (
                <li
                  key={
                    entry.kind === "field"
                      ? entry.field.key
                      : `${entry.field.key}:${entry.value.value}`
                  }
                >
                  <button
                    type="button"
                    data-index={i}
                    data-field={entry.kind === "field" ? entry.field.key : undefined}
                    className={cx(
                      "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px]",
                      i === active || isOpen ? "bg-hover text-fg" : "text-muted",
                    )}
                    onPointerLeave={(e) => entry.kind === "field" && onRowLeave(e, entry.field.key)}
                    onClick={() => {
                      setActive(i);
                      // On a phone's width the field with focus is gone: the values take it.
                      pick(i, phone);
                    }}
                  >
                    {entry.kind === "field" ? (
                      <>
                        <span className="flex size-4 items-center justify-center text-muted">
                          {entry.field.icon}
                        </span>
                        <span className="flex-1 truncate text-fg">{entry.field.label}</span>
                        {entry.field.selected.length > 0 && (
                          <span className="rounded bg-hover px-1.5 text-[11px] text-muted">
                            {entry.field.selected.length}
                          </span>
                        )}
                        <ChevronRight className="size-3.5 text-faint" />
                      </>
                    ) : (
                      <>
                        <Checkbox checked={entry.field.selected.includes(entry.value.value)} />
                        {entry.value.icon}
                        <span className="flex-1 truncate text-fg">
                          <span className="text-faint">{entry.field.label} › </span>
                          {entry.value.label}
                        </span>
                      </>
                    )}
                  </button>
                </li>
              );
            })}
            {entries.length === 0 && <li className="px-2 py-2 text-xs text-faint">No matches</li>}
          </ul>
        </div>
      )}
      {open && openField && (
        <ValuesPanel
          // Remounts when the keyboard enters a hover-opened submenu, so it takes focus.
          key={`${open.key}:${open.focus}`}
          panelRef={sub}
          field={openField}
          style={subPos ?? { top: open.row.top, left: -9999 }}
          autoFocus={open.focus}
          showBack={phone}
          onPointerEnter={() => {
            grace.current = null;
            clearTimeout(graceTimer.current);
          }}
          onBack={backToRoot}
          onClose={props.onClose}
        />
      )}
    </>
  );
}

/** A field's values with checkboxes: ticking keeps the panel open. */
function ValuesPanel(props: {
  panelRef: RefObject<HTMLDivElement | null>;
  field: FilterField;
  style: { top: number; left: number };
  autoFocus?: boolean;
  onPointerEnter?: () => void;
  /** Shows a button for `onBack`, where the first level isn't beside it. */
  showBack?: boolean;
  /** ← or Escape: back to the first level (or closed, when there is none). */
  onBack: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(props.autoFocus && !focusOpensKeyboard() ? 0 : -1);
  const input = useRef<HTMLInputElement>(null);
  const q = query.trim().toLowerCase();
  const values = props.field.values.filter((v) => v.label.toLowerCase().includes(q));

  return (
    <div
      ref={props.panelRef}
      className={cx(popoverClass, "w-56")}
      style={props.style}
      onClick={(e) => e.stopPropagation()}
      onPointerEnter={(e) => {
        props.onPointerEnter?.();
        // Typing now narrows this list, not the first level's.
        if (e.pointerType === "mouse") input.current?.focus({ preventScroll: true });
      }}
    >
      {props.showBack && (
        <button
          type="button"
          onClick={props.onBack}
          className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line px-3 text-[15px] font-medium"
        >
          <ChevronLeft className="size-5 text-muted" />
          {props.field.label}
        </button>
      )}
      <input
        ref={input}
        autoFocus={props.autoFocus && !focusOpensKeyboard()}
        className="h-9 w-full border-b border-line bg-transparent px-3 text-[13px] outline-none placeholder:text-faint"
        placeholder={`${props.field.label}…`}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, values.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            const v = values[active];
            if (v) props.field.toggle(v.value);
          } else if (e.key === "Escape" || (e.key === "ArrowLeft" && query === "")) {
            e.preventDefault();
            e.stopPropagation();
            props.onBack();
          } else if (e.key === "Tab") {
            e.preventDefault();
            props.onClose();
          }
        }}
      />
      <ul className="max-h-72 overflow-y-auto p-1">
        {values.map((v, i) => {
          const checked = props.field.selected.includes(v.value);
          return (
            <li key={v.value}>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={checked}
                className={cx(
                  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px]",
                  i === active ? "bg-hover text-fg" : "text-muted",
                )}
                onPointerMove={() => setActive(i)}
                onClick={() => props.field.toggle(v.value)}
              >
                <Checkbox checked={checked} />
                {v.icon}
                <span className="flex-1 truncate text-fg">{v.label}</span>
              </button>
            </li>
          );
        })}
        {values.length === 0 && <li className="px-2 py-2 text-xs text-faint">No matches</li>}
      </ul>
    </div>
  );
}

function Checkbox({ checked }: { checked: boolean }) {
  return (
    <span
      className={cx(
        "flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
        checked ? "border-accent bg-accent text-white" : "border-faint",
      )}
    >
      {checked && <Check className="size-2.5" strokeWidth={3} />}
    </span>
  );
}

/** Ray casting: is `p` inside the polygon? */
function inPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}
