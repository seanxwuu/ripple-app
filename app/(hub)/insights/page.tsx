"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, fmtStamp, hourLabel, use24h } from "@/components/client";
import { Thinking } from "@/components/Mark";
import Thumb from "@/components/Thumb";

// How posts did. The numbers are read back from each platform (lib/insights.ts);
// nothing here is typed in or estimated.

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ORDER = [1, 2, 3, 4, 5, 6, 0]; // Monday first
const num = (v: number | null | undefined) => (v == null ? "–" : v >= 10_000 ? `${(v / 1000).toFixed(v >= 100_000 ? 0 : 1)}k` : v.toLocaleString());
const Score = ({ v }: { v: number | null }) => (v == null ? <span className="muted">–</span> : <span className={`score ${v >= 1.2 ? "up" : v <= 0.8 ? "down" : ""}`} title="Against the usual post on the same platform. 1.0× is typical.">{v.toFixed(1)}×</span>);

export default function InsightsPage() {
  const [data, setData] = useState<any>(null);
  const [h24] = use24h();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = () => api("insights").then(setData).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  const run = async (what: "refresh" | "learn") => {
    setBusy(what);
    setError("");
    try {
      const out = await api(`insights/${what}`, { method: "POST" });
      if (what === "refresh") setData((d: any) => ({ ...d, ...out }));
      else load();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };

  if (!data) return <div className="stack"><div className="head"><h1>Insights</h1></div>{error ? <div className="note bad">{error}</div> : <Thinking>Loading…</Thinking>}</div>;

  const active = data.platforms.filter((p: any) => p.posts > 0);
  const total = (key: string) => (active.some((p: any) => p[key] != null) ? active.reduce((n: number, p: any) => n + (p[key] ?? 0), 0) : null);
  const cell = (day: number, hour: number) => data.grid.find((g: any) => g.day === day && g.hour === hour);
  const blocks = [6, 9, 12, 15, 18, 21, 0, 3].filter((h) => h >= 6 || data.grid.some((g: any) => g.hour === h));
  const PostLine = ({ p }: { p: any }) => (
    <div className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
      <Thumb item={p.mediaId ? { id: p.mediaId, kind: "video" } : null} size={40} />
      <div style={{ minWidth: 0, display: "grid", gap: 2 }}>
        <span><Score v={p.index} /> <span className="small muted">{fmtStamp(p.at, h24)} · {num(p.views)} views</span></span>
        <span className="small" style={{ overflowWrap: "anywhere" }}>{p.title || p.caption.slice(0, 110)}</span>
      </div>
    </div>
  );

  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Insights</h1>
          <p className="sub">Each post's numbers, read back from the platforms. A post is scored against the usual post on the same platform, so a TikTok and a Facebook video can be compared fairly, and Crest learns from what did best and worst.</p>
        </div>
        <div className="row" style={{ flex: "none" }}>
          {data.checkedAt && <span className="small muted">Checked {fmtStamp(data.checkedAt, h24)}</span>}
          <button className="btn sm" onClick={() => run("refresh")} disabled={!!busy || data.posts === 0}>{busy === "refresh" ? "Checking…" : "Check now"}</button>
        </div>
      </div>
      {error && <div className="note bad" role="alert">{error}</div>}

      {data.posts === 0 ? (
        <div className="note info">Nothing has been posted yet. Once posts go out from <Link href="/posts">Posts</Link>, their views, likes, comments and shares are read back here on their own: hourly for the first two days, then less often.</div>
      ) : (
        <>
          <div className="stats card">
            <div className="stat"><b>{data.posts}</b><span>posts sent</span></div>
            <div className="stat"><b>{num(total("views"))}</b><span>views</span></div>
            <div className="stat"><b>{num(total("likes"))}</b><span>likes</span></div>
            <div className="stat"><b>{num(total("comments"))}</b><span>comments</span></div>
            <div className="stat"><b>{num(total("shares"))}</b><span>shares</span></div>
          </div>

          <section className="card">
            <div className="card-head">
              <div><h2>What Crest has learned</h2><span className="small muted">{data.learnings ? `From ${data.learnings.posts} scored posts, ${fmtStamp(data.learnings.at, h24)}${data.learnings.by === "rules" ? " (worked out without a model)" : ""}. Crest and the caption writer read this before every new post.` : "Lessons drawn from your own numbers, rewritten as new posts come in."}</span></div>
              <button className="btn sm" onClick={() => run("learn")} disabled={!!busy || data.scored < 4}>{busy === "learn" ? "Reading the numbers…" : data.learnings ? "Learn again" : "Learn now"}</button>
            </div>
            {data.learnings ? <ul className="lessons">{data.learnings.text.split("\n").map((l: string) => l.replace(/^-\s*/, "").trim()).filter(Boolean).map((l: string) => <li key={l}>{l}</li>)}</ul>
              : <p className="small muted" style={{ margin: 0 }}>{data.scored < 4 ? `It takes at least 4 posts with numbers that can be compared (3 on the same platform). There ${data.scored === 1 ? "is" : "are"} ${data.scored} so far.` : "Press Learn now, or wait: this is written on its own once a day when there is something new."}</p>}
          </section>

          {(data.best.length > 0 || data.worst.length > 0) && (
            <div className="cols">
              <section className="card"><div className="card-head"><h2>Did best</h2></div><div className="stack">{data.best.map((p: any) => <PostLine key={p.id} p={p} />)}</div></section>
              <section className="card"><div className="card-head"><h2>Did worst</h2></div><div className="stack">{data.worst.map((p: any) => <PostLine key={p.id} p={p} />)}</div></section>
            </div>
          )}

          <section className="card">
            <div className="card-head"><div><h2>When posts do well</h2><span className="small muted">Average score of posts sent in each part of the week, in {data.timeZone.replace(/_/g, " ")}. The number in each square is how many posts it is based on.</span></div></div>
            {data.grid.length === 0 ? <p className="small muted" style={{ margin: 0 }}>This fills in once a platform has three posts to compare.</p> : (
              <>
                <div className="heat" style={{ gridTemplateColumns: "64px repeat(7, minmax(52px, 1fr))" }}>
                  <span />
                  {ORDER.map((d) => <span key={d} className="heat-head">{DAYS[d]}</span>)}
                  {blocks.map((h) => [
                    <span key={`h${h}`} className="heat-day">{hourLabel(h, h24)}</span>,
                    ...ORDER.map((d) => {
                      const c = cell(d, h);
                      const strength = c ? Math.min(Math.max((c.index - 0.4) / 1.6, 0), 1) : 0;
                      return <span key={`${d}-${h}`} className={`heat-cell ${c ? "" : "none"}`} title={c ? `${DAYS[d]} ${hourLabel(h, h24)}–${hourLabel((h + 3) % 24, h24)}: ${c.index.toFixed(1)}× from ${c.posts} post${c.posts === 1 ? "" : "s"}` : "No posts yet"} style={c ? { background: `color-mix(in srgb, var(--accent) ${Math.round(8 + strength * 82)}%, var(--surface))`, color: strength > 0.55 ? "var(--accent-ink)" : "var(--ink)" } : undefined}>{c ? c.posts : ""}</span>;
                    }),
                  ])}
                </div>
                <div className="heat-legend"><span>Below usual</span><i style={{ background: "color-mix(in srgb, var(--accent) 8%, var(--surface))" }} /><i style={{ background: "color-mix(in srgb, var(--accent) 45%, var(--surface))" }} /><i style={{ background: "color-mix(in srgb, var(--accent) 90%, var(--surface))" }} /><span>Above usual</span></div>
              </>
            )}
          </section>
        </>
      )}

      <section className="card">
        <div className="card-head"><div><h2>Best times to post</h2><span className="small muted">What "Best time" on the Posts page and Crest use. A platform runs on common starting points until it has {data.platforms[0]?.times.need ?? 6} scored posts of its own.</span></div></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Platform</th><th>Best times</th><th>Based on</th><th>Posts</th><th>Views</th><th>Likes</th><th>Comments</th><th>Shares</th></tr></thead>
            <tbody>
              {data.platforms.map((p: any) => (
                <tr key={p.channel}>
                  <td><b>{p.name}</b>{!p.connected && <><br /><span className="small muted">Not connected</span></>}</td>
                  <td>{p.times.slots.map((s: any) => `${s.dayName.slice(0, 3)} ${hourLabel(s.hour, h24)}`).join(" · ")}</td>
                  <td>{p.times.basis === "history" ? <span className="tag good">Your {p.times.posts} posts</span> : <span className="tag" title={`${p.times.posts} of ${p.times.need} scored posts so far`}>Starting points</span>}</td>
                  <td>{p.posts}</td><td>{num(p.views)}</td><td>{num(p.likes)}</td><td>{num(p.comments)}</td><td>{num(p.shares)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {data.hashtags.length > 0 && (
        <section className="card">
          <div className="card-head"><div><h2>Hashtags</h2><span className="small muted">Each hashtag used on two or more posts, with how those posts scored.</span></div></div>
          <div className="chips">{data.hashtags.map((t: any) => <span key={t.tag} className={`tag ${t.index >= 1.2 ? "good" : t.index <= 0.8 ? "bad" : ""}`} title={`${t.posts} posts`}>{t.tag} {t.index.toFixed(1)}×</span>)}</div>
        </section>
      )}

      {data.rows.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Every post</h2></div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Sent</th><th>Post</th><th>Score</th><th>Platform</th><th>Views</th><th>Likes</th><th>Comments</th><th>Shares</th></tr></thead>
              <tbody>
                {data.rows.flatMap((r: any) => r.channels.map((c: any, i: number) => (
                  <tr key={`${r.id}-${c.channel}`}>
                    {i === 0 && <td rowSpan={r.channels.length} style={{ whiteSpace: "nowrap", verticalAlign: "top" }}>{fmtStamp(r.at, h24)}</td>}
                    {i === 0 && <td rowSpan={r.channels.length} style={{ maxWidth: 340, verticalAlign: "top", overflowWrap: "anywhere" }}>{r.title && <b>{r.title}<br /></b>}{r.caption.slice(0, 140)}</td>}
                    <td><Score v={c.index} /></td>
                    <td>{c.url ? <a href={c.url} target="_blank" rel="noreferrer">{data.platforms.find((p: any) => p.channel === c.channel)?.name} ↗</a> : data.platforms.find((p: any) => p.channel === c.channel)?.name}{c.error && <><br /><span className="small muted" title={c.error}>{c.stats ? "Last check failed" : c.error.slice(0, 90)}</span></>}</td>
                    <td>{num(c.stats?.views)}</td><td>{num(c.stats?.likes)}</td><td>{num(c.stats?.comments)}</td><td>{num(c.stats?.shares)}</td>
                  </tr>
                )))}
              </tbody>
            </table>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>A dash means the platform does not give that number to apps. Scores appear once a platform has three posts to compare.</p>
        </section>
      )}
    </div>
  );
}
