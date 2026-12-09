import type { Priority, Status } from "../../shared/model";

/** Linear-style status glyphs drawn in SVG so they scale crisply and take the status colour. */
export const STATUS_COLOR: Record<Status, string> = {
  backlog: "#8a8f98",
  todo: "#c4c7cc",
  in_progress: "#f2c94c",
  done: "#5e6ad2",
  canceled: "#8a8f98",
};

export function StatusIcon({ status, size = 14 }: { status: Status; size?: number }) {
  const c = STATUS_COLOR[status];
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" className="shrink-0" aria-label={status}>
      {status === "backlog" && (
        <circle
          cx="7"
          cy="7"
          r="6"
          fill="none"
          stroke={c}
          strokeWidth="1.5"
          strokeDasharray="1.4 1.6"
        />
      )}
      {status === "todo" && <circle cx="7" cy="7" r="6" fill="none" stroke={c} strokeWidth="1.5" />}
      {status === "in_progress" && (
        <>
          <circle cx="7" cy="7" r="6" fill="none" stroke={c} strokeWidth="1.5" />
          <path d="M7 3.5 A3.5 3.5 0 0 1 7 10.5 Z" fill={c} />
        </>
      )}
      {status === "done" && (
        <>
          <circle cx="7" cy="7" r="6.5" fill={c} />
          <path
            d="M4.3 7.2 6.2 9 9.8 5.2"
            fill="none"
            stroke="white"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {status === "canceled" && (
        <>
          <circle cx="7" cy="7" r="6.5" fill={c} />
          <path d="M5 5l4 4M9 5l-4 4" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

export function PriorityIcon({ priority, size = 14 }: { priority: Priority; size?: number }) {
  if (priority === 0) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 14 14"
        className="shrink-0 text-faint"
        aria-label="No priority"
      >
        {[2, 6, 10].map((x) => (
          <rect key={x} x={x} y="6.25" width="2" height="1.5" rx="0.5" fill="currentColor" />
        ))}
      </svg>
    );
  }
  if (priority === 1) {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" className="shrink-0" aria-label="Urgent">
        <rect x="1" y="1" width="12" height="12" rx="3" fill="#f2994a" />
        <rect x="6.25" y="3.5" width="1.5" height="4.5" rx="0.75" fill="white" />
        <circle cx="7" cy="10" r="0.9" fill="white" />
      </svg>
    );
  }
  const bars = priority === 2 ? 3 : priority === 3 ? 2 : 1; // high, medium, low
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      className="shrink-0 text-muted"
      aria-label="Priority"
    >
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={1.5 + i * 4}
          y={9 - i * 3}
          width="3"
          height={3.5 + i * 3}
          rx="0.75"
          fill="currentColor"
          opacity={i < bars ? 1 : 0.25}
        />
      ))}
    </svg>
  );
}
