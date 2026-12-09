import { useState } from "react";
import { useWorkspace } from "../sync/use-workspace";
import { Overlay } from "./create-issue";
import { Button, Input } from "./ui";

export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const { sync } = useWorkspace();
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [backlog, setBacklog] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const derivedKey = keyTouched
    ? key
    : name
        .replace(/[^a-zA-Z0-9 ]/g, "")
        .split(/\s+/)
        .filter(Boolean)
        .map((w, _, all) => (all.length > 1 ? w[0] : w.slice(0, 3)))
        .join("")
        .toUpperCase()
        .slice(0, 5);

  return (
    <Overlay onClose={onClose}>
      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await sync.createProject({ name, key: derivedKey, backlogEnabled: backlog });
            onClose();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div>
          <h2 className="text-[15px] font-semibold">New project</h2>
          <p className="text-xs text-muted">
            Issues in this project get IDs like {derivedKey || "KEY"}-1.
          </p>
        </div>
        <div className="flex gap-2">
          <Input
            autoFocus
            placeholder="Project name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Input
            className="w-28 font-medium tracking-wide uppercase"
            placeholder="KEY"
            value={derivedKey}
            onChange={(e) => {
              setKeyTouched(true);
              setKey(
                e.target.value
                  .toUpperCase()
                  .replace(/[^A-Z0-9]/g, "")
                  .slice(0, 10),
              );
            }}
          />
        </div>
        <label className="flex items-center gap-2 text-[13px] text-muted">
          <input
            type="checkbox"
            checked={backlog}
            onChange={(e) => setBacklog(e.target.checked)}
            className="accent-accent"
          />
          Use a Backlog status (new issues start in Backlog instead of Todo)
        </label>
        {error && <p className="text-[13px] text-red-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !name.trim() || derivedKey.length < 2}
          >
            Create project
          </Button>
        </div>
      </form>
    </Overlay>
  );
}
