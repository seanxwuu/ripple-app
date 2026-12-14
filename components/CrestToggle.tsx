"use client";

import { useEffect, useState } from "react";

/** Remembers, per place, whether the person wants Crest's drafting help showing. */
export function useCrest(place: string, fallback = true) {
  const [on, setOn] = useState(fallback);
  useEffect(() => { try { const saved = localStorage.getItem(`ripple-crest-${place}`); if (saved) setOn(saved === "on"); } catch {} }, [place]);
  const set = (next: boolean) => { setOn(next); try { localStorage.setItem(`ripple-crest-${place}`, next ? "on" : "off"); } catch {} };
  return [on, set] as const;
}

/** The small pill that turns Crest's help on or off inside a form. */
export default function CrestToggle({ on, onChange }: { on: boolean; onChange: (next: boolean) => void }) {
  return (
    <button type="button" className={`crest-pill ${on ? "on" : ""}`} role="switch" aria-checked={on} aria-label="Crest drafting help" onClick={() => onChange(!on)}>
      <i aria-hidden />
      <span>Crest</span>
      <b>{on ? "On" : "Off"}</b>
    </button>
  );
}
