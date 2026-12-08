import { useEffect, useEffectEvent, useState } from "react";
import { Overlay } from "./create-issue";
import { Button, Input } from "./ui";

/**
 * A destructive-action confirm. With `typeToConfirm`, the button stays disabled until
 * that exact text is typed (used for project deletion).
 */
export function ConfirmDialog(props: {
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  typeToConfirm?: string;
  onConfirm: () => void | Promise<unknown>;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = !props.typeToConfirm || typed.trim() === props.typeToConfirm;

  const onClose = useEffectEvent(props.onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const confirm = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      await props.onConfirm();
      props.onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay onClose={props.onClose}>
      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void confirm();
        }}
      >
        <h2 className="text-[15px] font-semibold">{props.title}</h2>
        <div className="text-[13px] leading-relaxed text-muted">{props.body}</div>
        {props.typeToConfirm && (
          <label className="flex flex-col gap-1.5 text-[12px] text-muted">
            <span>
              Type <span className="font-mono font-semibold text-fg">{props.typeToConfirm}</span> to
              confirm
            </span>
            <Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={props.onClose}>Cancel</Button>
          <Button
            type="submit"
            variant="danger"
            disabled={!ready || busy}
            autoFocus={!props.typeToConfirm}
          >
            {props.confirmLabel}
          </Button>
        </div>
      </form>
    </Overlay>
  );
}
