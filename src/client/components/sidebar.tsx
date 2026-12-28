import { count, eq, inArray, not } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import { Link, useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import {
  ChevronDown,
  Columns3,
  LayoutList,
  LogIn,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  User,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { ROLE_LABEL } from "../../shared/model";
import { toggleTheme, useTheme } from "../lib/theme";
import { useConnectionStatus, useWorkspace } from "../sync/use-workspace";
import { ProjectBadge } from "./issue-fields";
import { Menu } from "./menu";
import { Avatar, Kbd, chord, cx } from "./ui";

export function Sidebar() {
  const { sync, workspace, workspaces, me, demo, openCreate, openPalette, openNewProject } =
    useWorkspace();
  const status = useConnectionStatus(sync);
  const theme = useTheme();
  const navigate = useNavigate();
  const search: { assignee?: string | string[]; view?: string; project?: string } = useSearch({
    strict: false,
  });
  // The list route parses `assignee` into an array; "My issues" is exactly ["me"].
  const myIssues = [search.assignee].flat().join() === "me";
  const { pathname } = useLocation();
  const onList = pathname === `/${workspace.slug}`;
  const { data: projects = [] } = useLiveQuery(() => sync.projects);
  // Counts are aggregated live queries: an issue changing updates one number, not a rescan.
  const { data: mine } = useLiveQuery({
    query: (q) =>
      q
        .from({ i: sync.issues })
        .where(({ i }) => eq(i.assigneeId, me.id))
        .where(({ i }) => inArray(i.status, ["todo", "in_progress"]))
        .select(({ i }) => ({ n: count(i.id) })),
  });
  const myOpen = mine[0]?.n ?? 0;
  const { data: openPerProject } = useLiveQuery({
    query: (q) =>
      q
        .from({ i: sync.issues })
        .where(({ i }) => not(inArray(i.status, ["done", "canceled"])))
        .groupBy(({ i }) => i.projectId)
        .select(({ i }) => ({ projectId: i.projectId, n: count(i.id) })),
  });
  const openCount = new Map(openPerProject.map((r) => [r.projectId, r.n]));
  const ws = workspace.slug;

  // One indicator element slides (CSS transform) to whichever item is active. Measured after
  // every render, since items move as projects load.
  const listRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    const list = listRef.current;
    const ind = indicatorRef.current;
    if (!list || !ind) return;
    const active = list.querySelector<HTMLElement>("[data-active]");
    if (!active) {
      ind.style.opacity = "0";
      placed.current = false;
      return;
    }
    const top = active.getBoundingClientRect().top - list.getBoundingClientRect().top;
    // First placement jumps; later ones animate.
    ind.style.transition = placed.current ? "" : "none";
    ind.style.transform = `translateY(${top}px)`;
    ind.style.height = `${active.offsetHeight}px`;
    ind.style.opacity = "1";
    placed.current = true;
  });

  return (
    <aside className="relative z-10 flex w-60 shrink-0 flex-col gap-4 py-3 pl-3 pr-3">
      <div className="flex items-center gap-1">
        <Menu
          placeholder="Switch workspace…"
          value={workspace.slug}
          onSelect={(slug) =>
            slug === "__new"
              ? navigate({ to: "/", search: { pick: true } })
              : navigate({ to: "/$ws", params: { ws: slug } })
          }
          items={[
            ...workspaces.map((w) => ({
              value: w.slug,
              label: w.name,
              icon: <WorkspaceMark name={w.name} />,
              hint: w.role,
            })),
            {
              value: "__new",
              label: "Create workspace…",
              icon: <Plus className="size-4 text-muted" />,
            },
          ]}
          trigger={(open) => (
            <button
              type="button"
              onClick={open}
              className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left hover:bg-hover"
            >
              <WorkspaceMark name={workspace.name} />
              <span className="truncate text-[13px] font-semibold">{workspace.name}</span>
              <ChevronDown className="size-3.5 shrink-0 text-faint" />
            </button>
          )}
        />
        <button
          type="button"
          title="Create issue (C)"
          disabled={workspace.role === "readonly"}
          onClick={() => openCreate()}
          className="flex size-8 items-center justify-center rounded-md border border-line bg-raised text-muted shadow-sm hover:text-fg disabled:opacity-40"
        >
          <Plus className="size-4" />
        </button>
      </div>

      <button
        type="button"
        onClick={openPalette}
        className="flex h-8 items-center gap-2 rounded-md border border-line px-2 text-[13px] text-faint hover:text-muted"
      >
        <Search className="size-3.5" />
        <span className="flex-1 text-left">Search</span>
        <Kbd>{chord("K")}</Kbd>
      </button>

      <div ref={listRef} className="relative flex flex-col gap-4">
        <div ref={indicatorRef} className="nav-indicator" aria-hidden />
        <nav className="flex flex-col gap-0.5">
          <NavItem
            ws={ws}
            to={{ assignee: "me" }}
            active={onList && myIssues && !search.project}
            icon={<User />}
            label="My issues"
            count={myOpen || undefined}
          />
          <NavItem
            ws={ws}
            to={{}}
            active={onList && !search.assignee && !search.project && search.view !== "board"}
            icon={<LayoutList />}
            label="All issues"
          />
          <NavItem
            ws={ws}
            to={{ view: "board" }}
            active={onList && search.view === "board" && !search.project && !search.assignee}
            icon={<Columns3 />}
            label="Board"
          />
        </nav>

        <div className="flex flex-col gap-0.5">
          <div className="flex items-center justify-between px-2 pb-1 text-[11px] font-medium text-faint">
            Projects
            {workspace.role === "admin" && (
              <button
                type="button"
                title="New project"
                onClick={openNewProject}
                className="rounded p-0.5 hover:bg-hover hover:text-fg"
              >
                <Plus className="size-3.5" />
              </button>
            )}
          </div>
          {projects.map((p) => (
            <NavItem
              ws={ws}
              key={p.id}
              to={{ project: p.key }}
              active={onList && search.project === p.key}
              icon={<ProjectBadge project={p} />}
              label={p.name}
              count={openCount.get(p.id) || undefined}
            />
          ))}
          {projects.length === 0 &&
            (workspace.role === "admin" ? (
              <button
                type="button"
                onClick={openNewProject}
                className="flex h-7 items-center gap-2 rounded-md border border-dashed border-line px-2 text-[13px] text-muted hover:bg-hover hover:text-fg [&_svg]:size-4"
              >
                <Plus />
                New project
              </button>
            ) : (
              <p className="px-2 text-xs text-faint">No projects yet</p>
            ))}
        </div>
      </div>

      <div className="mt-auto flex items-center gap-2.5 border-t border-line px-1 pt-3">
        <span
          className="relative shrink-0"
          title={
            status === "online" ? "Live" : status === "offline" ? "Reconnecting…" : "Connecting…"
          }
        >
          <Avatar name={me.name} size={26} />
          <span
            className={cx(
              "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-canvas",
              status === "online"
                ? "bg-emerald-500"
                : status === "offline"
                  ? "bg-red-500"
                  : "bg-amber-500",
            )}
          />
        </span>
        <div className="min-w-0 flex-1 leading-snug">
          <div className="truncate text-[13px] font-medium">{me.name}</div>
          <div
            className={cx(
              "truncate text-[11px] whitespace-nowrap",
              status === "online"
                ? "text-faint"
                : status === "offline"
                  ? "text-red-500"
                  : "text-amber-500",
            )}
          >
            {status === "online"
              ? ROLE_LABEL[workspace.role]
              : status === "offline"
                ? "Reconnecting…"
                : "Connecting…"}
          </div>
        </div>
        {!demo && (
          <Link
            to="/$ws/settings"
            params={{ ws }}
            title="Settings"
            className="shrink-0 rounded p-1.5 text-faint hover:bg-hover hover:text-fg"
            activeProps={{ className: "text-fg!" }}
          >
            <Settings className="size-3.5" />
          </Link>
        )}
        <button
          type="button"
          title="Toggle theme"
          onClick={toggleTheme}
          className="shrink-0 rounded p-1.5 text-faint hover:bg-hover hover:text-fg"
        >
          {theme === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
        </button>
        {demo && (
          <Link
            to="/"
            search={{ pick: true }}
            title="Sign in"
            className="shrink-0 rounded p-1.5 text-faint hover:bg-hover hover:text-fg"
          >
            <LogIn className="size-3.5" />
          </Link>
        )}
      </div>
    </aside>
  );
}

function NavItem(props: {
  ws: string;
  to: { assignee?: string; view?: "board"; project?: string };
  active: boolean;
  icon: ReactNode;
  label: string;
  count?: number;
}) {
  return (
    <Link
      to="/$ws"
      params={{ ws: props.ws }}
      search={props.to}
      data-active={props.active || undefined}
      className={cx(
        "relative z-[1] flex h-7 items-center gap-2 rounded-md px-2 text-[13px] transition-colors [&_svg]:size-4",
        props.active ? "text-fg" : "text-muted hover:bg-hover hover:text-fg",
      )}
    >
      {props.icon}
      <span className="flex-1 truncate">{props.label}</span>
      {props.count !== undefined && <span className="text-xs text-faint">{props.count}</span>}
    </Link>
  );
}

export function WorkspaceMark({ name }: { name: string }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-accent text-[11px] font-bold text-white">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
