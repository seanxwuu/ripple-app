"use client";

import { useEffect, useRef, useState } from "react";

// "Are you sure?" questions, shown by Ripple itself instead of the browser. A browser can be told to
// stop showing its own pop-ups, and then every Remove button silently does nothing; these always show.
//
// Everyday questions (remove, delete, disconnect) can be switched off under Settings, so the button just
// does it. Questions marked `always` (sending, posting, publishing, team and sign-in changes) are asked
// regardless, and so are the risk warnings, which have their own screens.

const KEY = "ripple-confirm";
export const confirmsOn = () => { try { return localStorage.getItem(KEY) !== "off"; } catch { return true; } };
export function useConfirms(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const read = () => setOn(confirmsOn());
    read();
    window.addEventListener("ripple-confirm", read);
    window.addEventListener("storage", read);
    return () => { window.removeEventListener("ripple-confirm", read); window.removeEventListener("storage", read); };
  }, []);
  return [on, (next) => { try { localStorage.setItem(KEY, next ? "on" : "off"); } catch {} window.dispatchEvent(new Event("ripple-confirm")); }];
}

type Question = { kind: "ask" | "text" | "tell"; message: string; initial?: string; done: (answer: boolean | string | null) => void };
let open: ((q: Question) => void) | null = null;

/** Yes or no. With `always` false it is skipped (answered yes) when the person switched everyday questions off. */
export function ask(message: string, always = false): Promise<boolean> {
  if (!always && !confirmsOn()) return Promise.resolve(true);
  if (!open) return Promise.resolve(typeof window !== "undefined" && window.confirm(message));
  return new Promise((done) => open!({ kind: "ask", message, done: (a) => done(a === true) }));
}
/** A line of text to type, or null when cancelled. */
export function askText(message: string, initial = ""): Promise<string | null> {
  if (!open) return Promise.resolve(typeof window !== "undefined" ? window.prompt(message, initial) : null);
  return new Promise((done) => open!({ kind: "text", message, initial, done: (a) => done(typeof a === "string" ? a : null) }));
}
/** Something to read, with one button. */
export function tell(message: string): Promise<void> {
  if (!open) { if (typeof window !== "undefined") window.alert(message); return Promise.resolve(); }
  return new Promise((done) => open!({ kind: "tell", message, done: () => done() }));
}

/** Shows the questions. Mounted once, at the top of the app. */
export default function Asker() {
  const [queue, setQueue] = useState<Question[]>([]);
  const [text, setText] = useState("");
  const yes = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const q = queue[0];
  useEffect(() => { open = (next) => setQueue((all) => { /* The same question pressed twice is asked once. */ if (all.some((x) => x.kind === next.kind && x.message === next.message)) { next.done(next.kind === "ask" ? false : null); return all; } return [...all, next]; }); return () => { open = null; }; }, []);
  useEffect(() => {
    if (!q) return;
    setText(q.initial ?? "");
    const timer = setTimeout(() => (q.kind === "text" ? box.current?.select() : yes.current?.focus()), 0);
    return () => clearTimeout(timer);
  }, [q]);
  if (!q) return null;
  const answer = (a: boolean | string | null) => { q.done(a); setQueue((all) => all.slice(1)); };
  const no = () => answer(q.kind === "ask" ? false : null);
  // The first sentence is the question; the rest explains what happens.
  const cut = q.message.search(/(?<=[?.!])\s/);
  const head = cut > 0 ? q.message.slice(0, cut) : q.message;
  const rest = cut > 0 ? q.message.slice(cut).trim() : "";
  return (
    <div className="scrim-modal ask-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) no(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); no(); } }}>
      <form className="card ask-box" role="alertdialog" aria-modal="true" aria-label={head} onSubmit={(e) => { e.preventDefault(); answer(q.kind === "text" ? text : true); }}>
        <h3>{head}</h3>
        {rest && <p className="small muted">{rest}</p>}
        {q.kind === "text" && <input ref={box} type="text" value={text} onChange={(e) => setText(e.target.value)} aria-label={head} />}
        <div className="row" style={{ justifyContent: "flex-end", marginTop: 14 }}>
          {q.kind !== "tell" && <button type="button" className="btn" onClick={no}>{q.kind === "ask" ? "No" : "Cancel"}</button>}
          <button ref={yes} type="submit" className="btn primary">{q.kind === "ask" ? "Yes" : q.kind === "text" ? "Save" : "OK"}</button>
        </div>
      </form>
    </div>
  );
}
