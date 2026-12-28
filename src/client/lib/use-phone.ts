import { useSyncExternalStore } from "react";

/** Below Tailwind's `md`: the tab bar, sheets instead of popovers. Styling uses `max-md:` instead. */
const PHONE = "(width < 48rem)";

export function usePhone(): boolean {
  return useSyncExternalStore(
    (fn) => {
      const query = window.matchMedia(PHONE);
      query.addEventListener("change", fn);
      return () => query.removeEventListener("change", fn);
    },
    () => window.matchMedia(PHONE).matches,
  );
}

/** Whether focusing a picker's search field would bring up an on-screen keyboard over its list. */
export const focusOpensKeyboard = () => window.matchMedia(`${PHONE} and (pointer: coarse)`).matches;

/**
 * Keeps `--keyboard` at the height the on-screen keyboard covers. Phones lay it over the page
 * instead of shrinking the page, so whatever sits at the bottom has to move up by itself.
 */
export function trackKeyboard() {
  const view = window.visualViewport;
  if (!view) return;
  const update = () => {
    // Pinch-zooming shrinks the visual viewport too; that is not a keyboard.
    const covered = view.scale > 1.01 ? 0 : window.innerHeight - view.height - view.offsetTop;
    document.documentElement.style.setProperty(
      "--keyboard",
      `${Math.max(0, Math.round(covered))}px`,
    );
  };
  view.addEventListener("resize", update);
  view.addEventListener("scroll", update);
}
