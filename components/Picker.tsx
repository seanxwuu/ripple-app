"use client";

import { useEffect, useMemo, useRef, useState } from "react";

// Two small dropdowns used across the hub in place of native selects:
// Picker (choose one, with search) and CheckMenu (tick several).

export type Option = { value: string; label: string; hint?: string; group?: string };

// Search ignores case, spaces and punctuation, so "seanwu" finds "sean.wu@company.com". It is also
// forgiving: the letters typed only have to appear in order, so "bkrep" finds "Book Report". Works in any script.
const squash = (text: string) => text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
const inOrder = (q: string, text: string) => { let i = 0; for (const ch of text) if (ch === q[i]) i++; return i === q.length; };
export const matches = (query: string, ...fields: (string | undefined)[]) => {
  const q = squash(query);
  return !q || fields.some((f) => { if (!f) return false; const t = squash(f); return t.includes(q) || inOrder(q, t); });
};
/** How well a field matches, for putting the closest matches first: an exact run of letters beats letters merely in order. */
export const closeness = (query: string, field: string) => { const q = squash(query), t = squash(field); return !q ? 0 : t.startsWith(q) ? 0 : t.includes(q) ? 1 : 2; };

function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const handle = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("mousedown", handle);
    document.addEventListener("keydown", handle);
    return () => {
      document.removeEventListener("mousedown", handle);
      document.removeEventListener("keydown", handle);
    };
  }, [open, close]);
  return ref;
}

export function Picker(props: {
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  ariaLabel: string;
  /** Shown on the button when the value is not one of the options. */
  fallback?: string;
  placeholder?: string;
  width?: number | string;
  align?: "left" | "right";
  /** An extra choice built from what was typed, such as "everyone matching …". */
  extra?: (query: string, shown: Option[]) => Option | null;
  /** Something below the choices, such as a box to upload a new one. It gets a function that closes the list. */
  footer?: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useDismiss(open, () => setOpen(false));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setQuery(""); setTimeout(() => input.current?.focus(), 0); } }, [open]);

  const shown = useMemo(() => props.options.filter((o) => matches(query, o.label, o.hint)), [props.options, query]);
  const extra = props.extra?.(query, shown) ?? null;
  const list = extra ? [extra, ...shown] : shown;
  const current = props.options.find((o) => o.value === props.value);
  const choose = (value: string) => { props.onChange(value); setOpen(false); };
  const searchable = props.options.length > 3 || Boolean(props.extra);

  let lastGroup: string | undefined;
  return (
    <div className="picker" ref={ref} style={{ width: props.width }}>
      <button type="button" className="picker-button" aria-haspopup="listbox" aria-expanded={open} aria-label={props.ariaLabel} onClick={() => setOpen(!open)}>
        <span>{current?.label ?? props.fallback ?? props.placeholder ?? "Choose…"}</span>
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className={`picker-list ${props.align === "right" ? "right" : ""}`}>
          {searchable && (
            <input ref={input} className="picker-search" type="text" value={query} placeholder={props.placeholder ?? "Search…"} aria-label={`Search ${props.ariaLabel.toLowerCase()}`}
              onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && list[0]) { e.preventDefault(); choose(list[0].value); } }} />
          )}
          <div className="picker-options" role="listbox" aria-label={props.ariaLabel}>
            {list.length === 0 && <div className="picker-empty">Nothing matches "{query}".</div>}
            {list.map((o) => {
              const header = o.group && o.group !== lastGroup ? <div className="picker-group" key={`g-${o.group}`}>{o.group}</div> : null;
              lastGroup = o.group;
              return [
                header,
                <button type="button" role="option" aria-selected={o.value === props.value} key={o.value} className={`picker-option ${o.value === props.value ? "on" : ""}`} onClick={() => choose(o.value)}>
                  <span>{o.label}</span>
                  {o.hint && <small>{o.hint}</small>}
                </button>,
              ];
            })}
          </div>
          {props.footer && <div className="picker-footer">{props.footer(() => setOpen(false))}</div>}
        </div>
      )}
    </div>
  );
}

export function CheckMenu(props: { label: string; items: { id: string; label: string }[]; checked: string[]; onChange: (next: string[]) => void; allLabel?: string; ariaLabel: string; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const all = props.checked.length === props.items.length;
  return (
    <div className="picker" ref={ref}>
      <button type="button" className="picker-button" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{props.label}</span>
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className={`picker-list ${props.align === "left" ? "" : "right"}`} role="group" aria-label={props.ariaLabel}>
          <div className="picker-options">
            {props.allLabel && <label className="picker-check all"><input type="checkbox" checked={all} onChange={() => props.onChange(all ? [] : props.items.map((i) => i.id))} /> {props.allLabel}</label>}
            {props.items.map((i) => (
              <label key={i.id} className="picker-check"><input type="checkbox" checked={props.checked.includes(i.id)} onChange={() => props.onChange(props.checked.includes(i.id) ? props.checked.filter((x) => x !== i.id) : [...props.checked, i.id])} /> {i.label}</label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * A button that opens a menu for acting on many things at once: the whole lot from its first row,
 * or only the groups ticked below it. The groups can be searched, so a long history stays usable.
 */
export function BulkMenu(props: { label: string; verb: string; total: number; groups: { id: string; name: string; count: number }[]; onRun: (groupIds: string[]) => void; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const ref = useDismiss(open, () => setOpen(false));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setQuery(""); setPicked([]); setTimeout(() => input.current?.focus(), 0); } }, [open]);
  const shown = useMemo(() => props.groups.filter((g) => matches(query, g.name)).sort((a, b) => closeness(query, a.name) - closeness(query, b.name) || b.count - a.count), [props.groups, query]);
  const count = props.groups.filter((g) => picked.includes(g.id)).reduce((n, g) => n + g.count, 0);
  const run = (ids: string[]) => { setOpen(false); props.onRun(ids); };
  // Whether more rows sit below what is showing, which is when the list fades out at the bottom.
  const rows = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = () => { const el = rows.current; setMore(Boolean(el && el.scrollHeight - el.scrollTop - el.clientHeight > 4)); };
  useEffect(() => { if (open) measure(); }, [open, shown.length]);
  return (
    <div className="picker" ref={ref}>
      <button type="button" className="btn sm" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)}>{props.label}</button>
      {open && (
        <div className={`picker-list bulk-menu ${props.align === "left" ? "" : "right"}`} role="dialog" aria-label={props.label}>
          <button type="button" className="picker-option bulk-all" onClick={() => run([])}><span>{props.verb} all</span><small>Everything here · {props.total} item{props.total === 1 ? "" : "s"}</small></button>
          <input ref={input} className="picker-search" type="text" value={query} placeholder="Search monitors" aria-label="Search monitors" onChange={(e) => setQuery(e.target.value)} />
          {/* Four rows show at a time; the rest scroll, fading out at the bottom while there is more below. */}
          <div className={`bulk-rows ${more ? "more" : ""}`} ref={rows} onScroll={measure}>
            {shown.length === 0 && <div className="picker-empty">No monitor matches "{query}".</div>}
            {shown.map((g) => (
              <button type="button" key={g.id} aria-pressed={picked.includes(g.id)} title={g.name} className={`bulk-row ${picked.includes(g.id) ? "on" : ""}`} onClick={() => setPicked(picked.includes(g.id) ? picked.filter((x) => x !== g.id) : [...picked, g.id])}>
                <span>{g.name}</span>
                <small>{g.count}</small>
              </button>
            ))}
          </div>
          <div className="bulk-foot">
            <button type="button" className="btn sm primary" disabled={!count} onClick={() => run(picked)}>{count ? `${props.verb} ${count} item${count === 1 ? "" : "s"}` : `${props.verb} selected`}</button>
          </div>
        </div>
      )}
    </div>
  );
}
