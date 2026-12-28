import { Link, useLocation, useSearch } from "@tanstack/react-router";
import { Columns3, LayoutList, Menu, Search, User } from "lucide-react";
import type { ReactNode } from "react";
import { useWorkspace } from "../sync/use-workspace";
import { useCurrentView } from "./sidebar";
import { cx } from "./ui";

/** Phones only: the main views at the bottom of the screen. Menu slides in the sidebar. */
export function TabBar({ menuOpen, onMenu }: { menuOpen: boolean; onMenu: () => void }) {
  const { workspace, openPalette } = useWorkspace();
  const view = useCurrentView();
  const { pathname } = useLocation();
  const { project }: { project?: string } = useSearch({ strict: false });
  const params = { ws: workspace.slug };
  // Projects and settings are reached through the menu.
  const inMenu = !!project || pathname === `/${workspace.slug}/settings`;
  return (
    <nav className="flex shrink-0 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] md:hidden">
      <Link
        to="/$ws"
        params={params}
        search={{ assignee: "me" }}
        className={tabClass(view === "mine" && !menuOpen)}
      >
        <Tab icon={<User />} label="My issues" />
      </Link>
      <Link to="/$ws" params={params} search={{}} className={tabClass(view === "all" && !menuOpen)}>
        <Tab icon={<LayoutList />} label="All issues" />
      </Link>
      <Link
        to="/$ws"
        params={params}
        search={{ view: "board" }}
        className={tabClass(view === "board" && !menuOpen)}
      >
        <Tab icon={<Columns3 />} label="Board" />
      </Link>
      <button type="button" onClick={openPalette} className={tabClass(false)}>
        <Tab icon={<Search />} label="Search" />
      </button>
      <button
        type="button"
        aria-expanded={menuOpen}
        onClick={onMenu}
        className={tabClass(menuOpen || inMenu)}
      >
        <Tab icon={<Menu />} label="Menu" />
      </button>
    </nav>
  );
}

const tabClass = (active: boolean) =>
  cx(
    "flex h-13 min-w-0 flex-1 flex-col items-center justify-center gap-1 [&_svg]:size-5",
    active ? "text-accent" : "text-muted",
  );

function Tab({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <>
      {icon}
      <span className="text-[10.5px] leading-none font-medium">{label}</span>
    </>
  );
}
