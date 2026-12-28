import { useRef, useState } from "react";
import type { ConnectedAgent } from "../../shared/model";
import { api } from "../api";

/** The user's connected agents, shared by the connect banner and the settings page. */
export function useAgents() {
  /** Null until the first answer. */
  const [agents, setAgents] = useState<ConnectedAgent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Disconnected here. Kept out of every later answer: the store behind it can lag by a minute. */
  const disconnected = useRef(new Set<string>());
  /** The banner and the settings page can ask at the same moment: one request answers both. */
  const loading = useRef<Promise<void> | null>(null);

  return {
    agents,
    error,
    load: () => {
      loading.current ??= api
        .agents()
        .then(
          (list) => setAgents(list.filter((a) => !disconnected.current.has(a.id))),
          (e: Error) => setError(e.message),
        )
        .finally(() => {
          loading.current = null;
        });
    },
    /** Rejects when the server refuses; the list is then unchanged. */
    disconnect: async (id: string) => {
      await api.disconnectAgent(id);
      disconnected.current.add(id);
      setAgents((list) => list?.filter((a) => a.id !== id) ?? null);
    },
  };
}
