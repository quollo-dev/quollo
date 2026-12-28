import { Bot } from "lucide-react";
import { useEffect, useEffectEvent } from "react";
import { useWorkspace } from "../../sync/use-workspace";
import { ConnectRow } from "../connect-agent";
import { Button } from "../ui";
import { Note, Row, Section, attempt } from "./section";

const onDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export function AgentsSection() {
  const { openConnect, agents: connected } = useWorkspace();
  const { agents, error, disconnect } = connected;

  const load = useEffectEvent(connected.load);
  useEffect(() => {
    load();
    // Connecting happens in another app or tab: ask again on the way back.
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  return (
    <Section
      title="Your agents"
      hint="They work as you, in every workspace you belong to."
      action={
        // With agents listed, the row under them connects another.
        !agents?.length && (
          <Button size="sm" onClick={openConnect}>
            Connect your agent
          </Button>
        )
      }
    >
      {!agents && <Note>{error ?? "Loading…"}</Note>}
      {agents?.length === 0 && <Note>None connected.</Note>}
      {agents?.map((a) => (
        <Row key={a.id}>
          <Bot className="size-4 shrink-0 text-muted" />
          <div className="flex min-w-0 flex-1 items-center gap-3 max-md:flex-col max-md:items-start max-md:gap-0">
            <span className="min-w-0 flex-1 truncate max-md:max-w-full">{a.name}</span>
            <span className="text-[12px] text-faint">Connected {onDate(a.connectedAt)}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void attempt(() => disconnect(a.id))}>
            Disconnect
          </Button>
        </Row>
      ))}
      {!!agents?.length && <ConnectRow />}
    </Section>
  );
}
