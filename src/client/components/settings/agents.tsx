import { Bot } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ConnectedAgent } from "../../../shared/model";
import { api } from "../../api";
import { useWorkspace } from "../../sync/use-workspace";
import { Button } from "../ui";
import { Note, Row, Section, attempt } from "./section";

const onDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export function AgentsSection() {
  const { openConnect } = useWorkspace();
  const [agents, setAgents] = useState<ConnectedAgent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Disconnected here. Kept out of every later answer: the store behind it can lag by a minute. */
  const disconnected = useRef(new Set<string>());

  useEffect(() => {
    const load = () =>
      void api.agents().then(
        (list) => setAgents(list.filter((a) => !disconnected.current.has(a.id))),
        (e: Error) => setError(e.message),
      );
    load();
    // Connecting happens in another app or tab: ask again on the way back.
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);

  return (
    <Section
      title="Your agents"
      hint="They work as you, in every workspace you belong to."
      action={
        <Button size="sm" onClick={openConnect}>
          Connect your agent
        </Button>
      }
    >
      {!agents && <Note>{error ?? "Loading…"}</Note>}
      {agents?.length === 0 && <Note>None connected.</Note>}
      {agents?.map((a) => (
        <Row key={a.id}>
          <Bot className="size-4 shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate">{a.name}</span>
          <span className="text-[12px] text-faint">Connected {onDate(a.connectedAt)}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              if (!(await attempt(() => api.disconnectAgent(a.id)))) return;
              disconnected.current.add(a.id);
              setAgents((list) => list?.filter((x) => x.id !== a.id) ?? null);
            }}
          >
            Disconnect
          </Button>
        </Row>
      ))}
    </Section>
  );
}
