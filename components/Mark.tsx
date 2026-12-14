// The Ripple mark: a drop and the rings spreading out from it. On its own it is
// the logo. With `thinking`, the rings swell outward one after another, to show
// that something is being worked on.
const RINGS = [9, 15, 21];

export default function Mark({ thinking = false, size, className = "", title }: { thinking?: boolean; size?: number; className?: string; title?: string }) {
  return (
    <svg className={`flower ${thinking ? "thinking" : ""} ${className}`} viewBox="0 0 48 48" style={size ? { width: size, height: size } : undefined} role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      {RINGS.map((r, i) => <circle key={r} className="petal" cx="24" cy="24" r={r} style={{ ["--i" as string]: i, ["--o" as string]: 1 - i * 0.3 }} />)}
      <circle className="heart" cx="24" cy="24" r="4" />
    </svg>
  );
}

/** A line of text with the moving mark, for anything that is loading or being thought about. */
export function Thinking({ children = "Working…" }: { children?: React.ReactNode }) {
  return <span className="thinking-line" role="status"><Mark thinking />{children}</span>;
}
