import { useLiveQuery } from "@tanstack/react-db";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LABEL_COLORS, type Label } from "../../../shared/model";
import { useWorkspace } from "../../sync/use-workspace";
import { ConfirmDialog } from "../confirm";
import { LabelDot } from "../issue-fields";
import { SheetBackdrop, popoverClass, useOutsideClose, usePlaceBelow } from "../menu";
import { reportFailure } from "../toast";
import { cx } from "../ui";
import { DeleteButton, EditableName, Note, Row, Section } from "./section";

export function LabelsSection() {
  const { sync } = useWorkspace();
  const { data: labels } = useLiveQuery({
    query: (q) => q.from({ l: sync.labels }).orderBy(({ l }) => l.name),
  });
  const [deleting, setDeleting] = useState<{ label: Label; issues: number } | null>(null);

  const update = (id: string, patch: Partial<Pick<Label, "name" | "color">>) =>
    reportFailure(sync.labels.update(id, (draft) => void Object.assign(draft, patch)));

  return (
    <Section title="Labels">
      {labels.length === 0 && <Note>No labels yet. Create them from any issue.</Note>}
      {labels.map((l) => (
        <Row key={l.id}>
          <ColorButton label={l} onPick={(color) => update(l.id, { color })} />
          <EditableName
            value={l.name}
            label={`Name of label ${l.name}`}
            maxLength={50}
            onSave={(name) => update(l.id, { name })}
          />
          <DeleteButton
            title={`Delete label ${l.name}`}
            onClick={() =>
              setDeleting({
                label: l,
                issues: sync.issues.toArray.filter((i) => i.labelIds.includes(l.id)).length,
              })
            }
          />
        </Row>
      ))}
      {deleting && (
        <ConfirmDialog
          title={`Delete label ${deleting.label.name}?`}
          body={
            deleting.issues === 0
              ? "No issue uses it."
              : `It comes off ${deleting.issues === 1 ? "1 issue" : `${deleting.issues} issues`}. The issues stay.`
          }
          confirmLabel="Delete label"
          onConfirm={() => {
            // Someone else may have deleted it while this was open; deleting it again would throw.
            if (sync.labels.has(deleting.label.id))
              reportFailure(sync.labels.delete(deleting.label.id));
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </Section>
  );
}

function ColorButton({ label, onPick }: { label: Label; onPick: (color: string) => void }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  return (
    <>
      <button
        type="button"
        title="Change color"
        aria-label={`Change color of ${label.name}`}
        onClick={(e) => setRect(e.currentTarget.getBoundingClientRect())}
        className="flex size-6 shrink-0 items-center justify-center rounded hover:bg-hover"
      >
        <LabelDot color={label.color} size={12} />
      </button>
      {rect &&
        createPortal(
          <Swatches
            rect={rect}
            value={label.color}
            onPick={onPick}
            onClose={() => setRect(null)}
          />,
          document.body,
        )}
    </>
  );
}

function Swatches(props: {
  rect: DOMRect;
  value: string;
  onPick: (color: string) => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: props.rect.bottom + 4, left: props.rect.left });
  usePlaceBelow(panel, props.rect, "start", setPos);
  useOutsideClose([panel], props.onClose);
  return (
    <>
      <SheetBackdrop onClose={props.onClose} />
      <div
        ref={panel}
        style={pos}
        onKeyDown={(e) => e.key === "Escape" && props.onClose()}
        className={cx(
          popoverClass,
          "flex gap-1 p-1.5 max-md:flex-row! max-md:justify-around max-md:px-3 max-md:pt-4 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))]!",
        )}
      >
        {LABEL_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            autoFocus={color === props.value}
            aria-label={color}
            aria-pressed={color === props.value}
            onClick={() => {
              if (color !== props.value) props.onPick(color);
              props.onClose();
            }}
            className={cx(
              "flex size-6 items-center justify-center rounded outline-none max-md:size-10 hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent/60",
              color === props.value && "bg-hover",
            )}
          >
            <LabelDot color={color} size={14} />
          </button>
        ))}
      </div>
    </>
  );
}
