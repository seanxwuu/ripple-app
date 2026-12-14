"use client";

import { useMemo, useState } from "react";
import { fmtTime, hourLabel } from "./client";

// Posts laid out on a calendar: a week with the hours down the side, or a
// whole month. Scheduled posts are light (not sent yet), sent ones solid, and ones that failed or were missed red.

type Post = { id: string; text: string; status: string; scheduledAt?: string; createdAt: string; channels: string[] };
const DAY = 864e5;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const startOfWeek = (d: Date) => { const s = startOfDay(d); s.setDate(s.getDate() - ((s.getDay() + 6) % 7)); return s; };
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const tone = (status: string) => (status === "scheduled" || status === "posting" ? "due" : status === "posted" ? "sent" : status === "partial" || status === "draft" ? "part" : "bad");

export default function PostCalendar({ posts, h24, names, onOpen, openId }: { posts: Post[]; h24: boolean; names: Record<string, string>; onOpen: (id: string) => void; openId: string }) {
  const [span, setSpan] = useState<"week" | "month">("week");
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  const today = startOfDay(new Date());
  const items = useMemo(() => posts.map((p) => ({ p, at: new Date(p.scheduledAt ?? p.createdAt) })).filter((x) => !Number.isNaN(x.at.getTime())).sort((a, b) => a.at.getTime() - b.at.getTime()), [posts]);
  const move = (by: number) => { const next = new Date(anchor); if (span === "week") next.setDate(next.getDate() + by * 7); else next.setMonth(next.getMonth() + by, 1); setAnchor(next); };

  const chip = (x: (typeof items)[number], withTime = true) => (
    <button key={x.p.id} type="button" className={`cal-chip ${tone(x.p.status)} ${openId === x.p.id ? "open" : ""}`} onClick={() => onOpen(openId === x.p.id ? "" : x.p.id)} title={`${fmtTime(x.at.toISOString(), h24)} · ${x.p.channels.map((c) => names[c] ?? c).join(", ")} · ${x.p.text.slice(0, 200)}`}>
      {withTime && <b>{fmtTime(x.at.toISOString(), h24)}</b>} {x.p.text}
    </button>
  );

  let body: React.ReactNode;
  let label: string;
  if (span === "week") {
    const first = startOfWeek(anchor);
    const days = Array.from({ length: 7 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
    const inWeek = items.filter((x) => x.at >= first && x.at.getTime() < first.getTime() + 7 * DAY + 3600_000 && days.some((d) => sameDay(d, x.at)));
    // The working day by default, widened to take in anything earlier or later that week.
    const from = Math.min(8, ...inWeek.map((x) => x.at.getHours()));
    const to = Math.max(18, ...inWeek.map((x) => x.at.getHours()));
    const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const last = days[6];
    label = `${first.toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${last.toLocaleDateString(undefined, { month: first.getMonth() === last.getMonth() ? undefined : "short", day: "numeric" })}, ${last.getFullYear()}`;
    body = (
      <div className="cal-week" role="grid" aria-label={`Posts for the week of ${label}`}>
        <span />
        {days.map((d, i) => <span key={i} className={`cal-day ${sameDay(d, today) ? "today" : ""}`}>{DAYS[i]} <b>{d.getDate()}</b></span>)}
        {hours.map((h) => [
          <span key={`h${h}`} className="cal-hour">{hourLabel(h, h24)}</span>,
          ...days.map((d, i) => (
            <div key={`${h}-${i}`} className={`cal-cell ${sameDay(d, today) ? "today" : ""}`} role="gridcell">
              {inWeek.filter((x) => sameDay(x.at, d) && x.at.getHours() === h).map((x) => chip(x))}
            </div>
          )),
        ])}
      </div>
    );
  } else {
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const gridStart = startOfWeek(first);
    const weeks = Math.ceil(((first.getDay() + 6) % 7 + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
    const days = Array.from({ length: weeks * 7 }, (_, i) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i));
    label = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    body = (
      <div className="cal-month" role="grid" aria-label={`Posts in ${label}`}>
        {DAYS.map((d) => <span key={d} className="cal-day">{d}</span>)}
        {days.map((d, i) => {
          const mine = items.filter((x) => sameDay(x.at, d));
          return (
            <div key={i} className={`cal-box ${d.getMonth() === first.getMonth() ? "" : "out"} ${sameDay(d, today) ? "today" : ""}`} role="gridcell">
              <span className="cal-num">{d.getDate()}</span>
              {mine.slice(0, 3).map((x) => chip(x))}
              {mine.length > 3 && <button type="button" className="cal-more" onClick={() => { setAnchor(d); setSpan("week"); }}>+{mine.length - 3} more</button>}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="cal">
      <div className="cal-bar">
        <div className="row" style={{ gap: 6 }}>
          <button type="button" className="btn sm cal-arrow" aria-label={span === "week" ? "Previous week" : "Previous month"} onClick={() => move(-1)}>‹</button>
          <button type="button" className="btn sm cal-arrow" aria-label={span === "week" ? "Next week" : "Next month"} onClick={() => move(1)}>›</button>
          <button type="button" className="btn ghost sm" onClick={() => setAnchor(today)}>Today</button>
          <b className="cal-label">{label}</b>
        </div>
        <div className="row" style={{ gap: 10 }}>
          <span className="cal-key"><i className="part" /> Draft <i className="due" /> Scheduled <i className="sent" /> Sent <i className="bad" /> Failed</span>
          <label className="hours">Show
            <select value={span} onChange={(e) => setSpan(e.target.value as "week" | "month")} aria-label="How much of the calendar to show"><option value="week">Week</option><option value="month">Month</option></select>
          </label>
        </div>
      </div>
      {body}
    </div>
  );
}
