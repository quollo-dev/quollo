import { ArrowRight, Check, Copy, X } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { useWorkspace } from "../sync/use-workspace";
import { Overlay } from "./create-issue";
import { Row } from "./settings/section";
import { Button, CopyButton, cx, useCopy } from "./ui";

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

const CLIENTS = ["Coding agent", "Claude", "ChatGPT", "Other"] as const;
type Client = (typeof CLIENTS)[number];

/** Pasted into a coding agent, which knows its own way to add a server: no per-agent commands. */
const connectPrompt = (url: string) =>
  `Connect yourself to quollo, my issue tracker, over MCP.

1. Add this remote MCP server (streamable HTTP, OAuth) for my user, not only this project. Name: quollo. URL: ${url}
2. Start the sign-in. It opens my browser, and I approve it there. Never ask me for a password or token. If you can't start it yourself, tell me exactly what to run.
3. Check that it works by listing my quollo projects. If the tools only load in a new session, tell me to restart.`;

/** How to add quollo's MCP server to each client. Signing in happens in the browser, over OAuth. */
export function ConnectAgentDialog({ onClose }: { onClose: () => void }) {
  const [client, setClient] = useState<Client>("Coding agent");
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
          {client === "Coding agent" && (
            <Step label="Paste this into Claude Code, Codex, Cursor or any other coding agent. It connects itself, and you approve the sign-in in your browser">
              <Prompt text={connectPrompt(url)} />
            </Step>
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
          {client === "Other" && (
            <Step label="Add this URL to any client that supports remote MCP servers with OAuth">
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

function Prompt({ text }: { text: string }) {
  const { copied, copy } = useCopy(text);
  return (
    <>
      <p className="max-h-[40vh] overflow-y-auto rounded-md border border-line bg-panel px-3 py-2.5 text-[12px] leading-relaxed break-words whitespace-pre-wrap">
        {text}
      </p>
      <Button variant="primary" className="mt-1.5 self-end max-md:self-stretch" onClick={copy}>
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        {copied ? "Copied" : "Copy prompt"}
      </Button>
    </>
  );
}
