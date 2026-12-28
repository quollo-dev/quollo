import { ilike, or } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import { useNavigate } from "@tanstack/react-router";
import { Command } from "cmdk";
import { Bot, Columns3, Inbox, LayoutList, Moon, Plus, Search, Settings, User } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Issue } from "../../shared/model";
import { toggleTheme } from "../lib/theme";
import { useWorkspace } from "../sync/use-workspace";
import { StatusIcon } from "./icons";
import { Overlay } from "./create-issue";

/**
 * ⌘K: jump to any issue (title/key from the live collection, plus server full-text search over
 * descriptions), or run a command.
 */
export function CommandPalette({
  onClose,
  onCreate,
  onConnect,
}: {
  onClose: () => void;
  onCreate: () => void;
  onConnect: () => void;
}) {
  const { sync, workspace, demo } = useWorkspace();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const q = query.toLowerCase().trim();
  // Empty query: the 30 most recently updated. Typed: title contains / key starts with. ilike has
  // no escape, so a typed % or _ only widens the match; the exact check below narrows it again.
  const { data: issues } = useLiveQuery({
    query: (qb) =>
      q
        ? qb
            .from({ i: sync.issues })
            .where(({ i }) => or(ilike(i.title, `%${q}%`), ilike(i.key, `${q}%`)))
            .orderBy(({ i }) => i.updatedAt, "desc")
        : qb
            .from({ i: sync.issues })
            .orderBy(({ i }) => i.updatedAt, "desc")
            .limit(30),
  });
  // Server matches, tagged with the query they answer: a stale answer is simply not shown.
  const [remote, setRemote] = useState<{ query: string; issues: Issue[] }>({
    query: "",
    issues: [],
  });

  useEffect(() => {
    if (query.trim().length < 2) return;
    // An answer that lands after the query moved on must not overwrite a newer one.
    let current = true;
    const t = setTimeout(() => {
      sync.search(query).then(
        (found) => current && setRemote({ query, issues: found }),
        () => current && setRemote({ query, issues: [] }),
      );
    }, 150);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [query, sync]);

  const results = useMemo(() => {
    const local = q
      ? issues.filter((i) => i.title.toLowerCase().includes(q) || i.key.toLowerCase().startsWith(q))
      : issues;
    const seen = new Set(local.map((i) => i.id));
    const server = remote.query === query ? remote.issues : [];
    return [...local, ...server.filter((i) => !seen.has(i.id))].slice(0, 30);
  }, [issues, remote, q, query]);

  const go = (fn: () => void) => {
    fn();
    onClose();
  };
  const ws = workspace.slug;

  return (
    <Overlay onClose={onClose} wide>
      <Command
        shouldFilter={false}
        loop
        className="flex flex-col"
        onKeyDown={(e) => e.key === "Escape" && onClose()}
      >
        <div className="flex items-center gap-2 border-b border-line px-4">
          <Search className="size-4 text-faint" />
          <Command.Input
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder="Search issues or type a command…"
            className="h-12 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
          />
          <button
            type="button"
            onClick={onClose}
            // Enter here presses this button; the palette would run the highlighted command.
            onKeyDown={(e) => e.key === "Enter" && e.stopPropagation()}
            className="py-2 text-[14px] text-muted md:hidden"
          >
            Cancel
          </button>
        </div>
        <Command.List className="max-h-[50vh] overflow-y-auto p-1.5 max-md:max-h-[calc(100dvh-var(--keyboard,0px)-4.75rem)]">
          <Command.Empty className="px-3 py-6 text-center text-[13px] text-faint">
            No results
          </Command.Empty>
          {!query && (
            <Command.Group heading="Commands" className="cmdk-group">
              <Item
                icon={<Plus />}
                label="Create issue"
                shortcut="C"
                onSelect={() => go(onCreate)}
              />
              <Item
                icon={<User />}
                label="Go to My issues"
                onSelect={() =>
                  go(
                    () => void navigate({ to: "/$ws", params: { ws }, search: { assignee: "me" } }),
                  )
                }
              />
              <Item
                icon={<LayoutList />}
                label="Go to All issues"
                onSelect={() => go(() => void navigate({ to: "/$ws", params: { ws }, search: {} }))}
              />
              <Item
                icon={<Columns3 />}
                label="Go to Board"
                onSelect={() =>
                  go(() => void navigate({ to: "/$ws", params: { ws }, search: { view: "board" } }))
                }
              />
              {/* An agent signs in as a real user, so it can't reach a demo. */}
              {!demo && (
                <Item icon={<Bot />} label="Connect your agent" onSelect={() => go(onConnect)} />
              )}
              {!demo && (
                <Item
                  icon={<Settings />}
                  label="Settings"
                  onSelect={() => go(() => void navigate({ to: "/$ws/settings", params: { ws } }))}
                />
              )}
              <Item
                icon={<Moon />}
                label="Toggle light / dark theme"
                onSelect={() => go(toggleTheme)}
              />
              <Item
                icon={<Inbox />}
                label="Switch workspace"
                onSelect={() => go(() => void navigate({ to: "/", search: { pick: true } }))}
              />
            </Command.Group>
          )}
          {results.length > 0 && (
            <Command.Group heading={query ? "Issues" : "Recent issues"} className="cmdk-group">
              {results.map((issue) => (
                <Command.Item
                  key={issue.id}
                  value={issue.id}
                  onSelect={() =>
                    go(
                      () =>
                        void navigate({ to: "/$ws/issue/$key", params: { ws, key: issue.key } }),
                    )
                  }
                  className="flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[13px] max-md:h-11 max-md:text-[14px] data-[selected=true]:bg-hover"
                >
                  <StatusIcon status={issue.status} />
                  <span className="w-14 shrink-0 text-xs text-faint">{issue.key}</span>
                  <span className="truncate">{issue.title}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
        </Command.List>
      </Command>
    </Overlay>
  );
}

function Item(props: {
  icon: React.ReactElement;
  label: string;
  shortcut?: string;
  onSelect: () => void;
}) {
  return (
    <Command.Item
      value={props.label}
      onSelect={props.onSelect}
      className="flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[13px] max-md:h-11 max-md:text-[14px] text-fg data-[selected=true]:bg-hover [&_svg]:size-4 [&_svg]:text-muted"
    >
      {props.icon}
      <span className="flex-1">{props.label}</span>
      {props.shortcut && <span className="text-xs text-faint max-md:hidden">{props.shortcut}</span>}
    </Command.Item>
  );
}
