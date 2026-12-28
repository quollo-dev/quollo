import { ArrowRight, X } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { useWorkspace } from "../sync/use-workspace";
import { Overlay } from "./create-issue";
import { Row } from "./settings/section";
import { Button, CopyButton, cx } from "./ui";

const DISMISSED_KEY = "quollo:connect-banner-dismissed";
const PITCH = "Let your agent work your issues.";
const PITCH_DETAIL = "Connect over MCP, free with your account.";

/**
 * The strip above the app that points at the MCP server, for someone with no agent connected yet,
 * until dismissed in this browser.
 */
export function ConnectBanner() {
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY) !== null);
  if (dismissed) return null;
  return (
    <UndismissedBanner
      onDismiss={() => {
        localStorage.setItem(DISMISSED_KEY, "1");
        setDismissed(true);
      }}
    />
  );
}

/** Its own component, so a dismissed banner never asks for the agents. */
function UndismissedBanner({ onDismiss }: { onDismiss: () => void }) {
  const { agents, openConnect } = useWorkspace();
  const hasAgent = !!agents.agents?.length;

  const load = useEffectEvent(agents.load);
  useEffect(() => {
    if (hasAgent) return;
    load();
    // Connecting happens in another app or tab: ask again on the way back.
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [hasAgent]);

  // Not while the list is still loading: it would flash for someone who has one.
  if (!agents.agents || hasAgent) return null;
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-1.5 text-[13px]">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className="truncate font-medium">{PITCH}</span>
        <AgentLogos className="max-md:hidden" />
        <span className="hidden truncate text-muted md:inline">{PITCH_DETAIL}</span>
      </div>
      <ConnectButton onClick={openConnect} />
      <button
        type="button"
        aria-label="Dismiss"
        className="shrink-0 rounded p-1 text-faint max-md:-mr-2 max-md:p-2 hover:bg-hover hover:text-fg"
        onClick={onDismiss}
      >
        <X className="size-4" />
      </button>
    </div>
  );
}

/** The banner's line as the last row of the connected agents, for adding another. */
export function ConnectRow() {
  const { openConnect } = useWorkspace();
  return (
    <Row>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium max-md:whitespace-normal">{PITCH}</p>
        <p className="truncate text-[12px] text-muted max-md:whitespace-normal">{PITCH_DETAIL}</p>
      </div>
      <AgentLogos className="max-md:hidden" />
      <ConnectButton onClick={openConnect} />
    </Row>
  );
}

function AgentLogos({ className }: { className?: string }) {
  return (
    <img
      src="/agent-logos.svg"
      alt="Claude, ChatGPT, Codex, Antigravity, Grok Build and Pi"
      width={182}
      height={53}
      className={cx("-my-1 h-8 w-auto shrink-0", className)}
    />
  );
}

function ConnectButton({ onClick }: { onClick: () => void }) {
  return (
    <Button size="sm" className="rounded-full! px-3" onClick={onClick}>
      Connect <ArrowRight className="size-3.5" />
    </Button>
  );
}

const CLIENTS = [
  "Claude Code",
  "Codex",
  "Claude",
  "ChatGPT",
  "Antigravity",
  "Grok Build",
  "Pi",
  "Other",
] as const;
type Client = (typeof CLIENTS)[number];

/** How to add quollo's MCP server to each client. Signing in happens in the browser, over OAuth. */
export function ConnectAgentDialog({ onClose }: { onClose: () => void }) {
  const [client, setClient] = useState<Client>("Claude Code");
  const url = `${window.location.origin}/mcp`;

  const close = useEffectEvent(onClose);
  useEffect(() => {
    // Focus is on a button here, not a field, so the page's shortcuts behind the dialog would run:
    // Esc leaves an issue, Enter opens one, 1–5 set a status.
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return (
    <Overlay onClose={onClose} wide>
      <div className="flex flex-col gap-4 p-5">
        <div className="flex items-start gap-2">
          <div className="flex-1">
            <h2 className="text-[15px] font-semibold">Connect your agent</h2>
            <p className="text-xs text-muted">
              It works as you, with your role, in every workspace you belong to.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="rounded p-1 text-faint hover:bg-hover hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="flex flex-wrap gap-1 border-b border-line pb-2">
          {CLIENTS.map((c) => (
            <button
              key={c}
              type="button"
              autoFocus={c === client}
              aria-pressed={c === client}
              onClick={() => setClient(c)}
              className={cx(
                "h-7 rounded-md px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
                c === client ? "bg-hover font-medium text-fg" : "text-muted hover:text-fg",
              )}
            >
              {c}
            </button>
          ))}
        </div>
        <div className="flex min-h-40 flex-col gap-4 text-[13px]">
          {client === "Claude Code" && (
            <>
              <Step label="Add the server">
                <Snippet
                  text={`claude mcp add --transport http --scope user quollo ${url}`}
                  copyTitle="Copy command"
                />
              </Step>
              <Step label="Sign in">
                <Snippet text="claude mcp login quollo" copyTitle="Copy command" />
              </Step>
            </>
          )}
          {client === "Codex" && (
            <>
              <Step label="Add the server. Codex opens your browser to sign in">
                <Snippet text={`codex mcp add quollo --url ${url}`} copyTitle="Copy command" />
              </Step>
              <Step label="To sign in again later">
                <Snippet text="codex mcp login quollo" copyTitle="Copy command" />
              </Step>
            </>
          )}
          {client === "Claude" && (
            <>
              <Step
                label={
                  <>
                    Open{" "}
                    <a
                      href="https://claude.ai/customize/connectors"
                      target="_blank"
                      rel="noreferrer"
                      className="text-accent hover:underline"
                    >
                      Claude's connectors
                    </a>
                    , choose Add, then Add custom connector, and paste this URL
                  </>
                }
              >
                <Snippet text={url} copyTitle="Copy URL" />
              </Step>
              <p className="text-xs text-muted">
                On Team and Enterprise plans, an owner adds it in the organization settings first.
              </p>
            </>
          )}
          {client === "ChatGPT" && (
            <>
              <Step
                label={
                  <>
                    On the web, open{" "}
                    <a
                      href="https://chatgpt.com/plugins"
                      target="_blank"
                      rel="noreferrer"
                      className="text-accent hover:underline"
                    >
                      ChatGPT's plugins
                    </a>
                    , choose + then Add custom MCP server, paste this URL and pick OAuth
                  </>
                }
              >
                <Snippet text={url} copyTitle="Copy URL" />
              </Step>
              <p className="text-xs text-muted">
                Not every plan allows custom servers. In a workspace, an admin may have to add it.
              </p>
            </>
          )}
          {client === "Antigravity" && (
            <>
              <Step label="Add the server to Antigravity CLI">
                <Snippet text={`agy mcp add --type http quollo ${url}`} copyTitle="Copy command" />
              </Step>
              <Step label="Sign in: run this inside Antigravity CLI, select quollo, then Authenticate">
                <Snippet text="/mcp" copyTitle="Copy command" />
              </Step>
            </>
          )}
          {client === "Grok Build" && (
            <>
              <Step label="Add the server">
                <Snippet
                  text={`grok mcp add --transport http quollo ${url}`}
                  copyTitle="Copy command"
                />
              </Step>
              <Step label="Sign in">
                <Snippet text="grok mcp login quollo" copyTitle="Copy command" />
              </Step>
            </>
          )}
          {client === "Pi" && (
            <>
              <Step label="Add the server">
                <Snippet text={`pi mcp add quollo --url ${url}`} copyTitle="Copy command" />
              </Step>
              <Step label="Sign in">
                <Snippet text="pi mcp login quollo" copyTitle="Copy command" />
              </Step>
            </>
          )}
          {client === "Other" && (
            <Step label="Add this URL to any client that supports remote MCP servers with OAuth, such as Cursor">
              <Snippet text={url} copyTitle="Copy URL" />
            </Step>
          )}
        </div>
      </div>
    </Overlay>
  );
}

function Step({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-muted">{label}</p>
      {children}
    </div>
  );
}

function Snippet({ text, copyTitle }: { text: string; copyTitle: string }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-line bg-panel py-1.5 pr-1.5 pl-3">
      <code className="min-w-0 flex-1 font-mono text-[12px] break-all">{text}</code>
      <CopyButton value={text} title={copyTitle} />
    </div>
  );
}
