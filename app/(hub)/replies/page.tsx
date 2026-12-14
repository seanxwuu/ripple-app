"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, fmtStamp, use24h } from "@/components/client";
import { Thinking } from "@/components/Mark";
import { ask, askText } from "@/components/ask";

// Comments on what Ripple posted, each with an answer written by Crest. A
// platform either holds its answers for a person or sends them on its own.

const KIND: Record<string, [string, string]> = { question: ["Question", "good"], praise: ["Praise", ""], lead: ["Wants more", "good"], complaint: ["Complaint", "bad"], spam: ["Spam", "warn"], other: ["Other", ""] };
const STATUS: Record<string, [string, string]> = { new: ["Needs a reply", "warn"], drafted: ["Draft ready", "warn"], scheduled: ["Lined up", ""], sent: ["Answered", "good"], skipped: ["Skipped", ""], failed: ["Failed", "bad"] };
const HOURS = Array.from({ length: 25 }, (_, i) => i);
const boxTime = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

export default function RepliesPage() {
  const [data, setData] = useState<any>(null);
  const [h24] = use24h();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [tab, setTab] = useState<"waiting" | "scheduled" | "done">("waiting");
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [times, setTimes] = useState<Record<string, string>>({});
  const [guidance, setGuidance] = useState<string | null>(null);
  const load = () => api("replies").then((d) => { setData(d); return d; }).catch((e) => setError(e.message));
  useEffect(() => { load(); const timer = setInterval(load, 30_000); return () => clearInterval(timer); }, []);

  if (!data) return <div className="stack"><div className="head"><h1>Replies</h1></div>{error ? <div className="note bad">{error}</div> : <Thinking>Loading…</Thinking>}</div>;
  const s = data.settings;
  const hour = (h: number) => (h24 ? `${String(h % 24).padStart(2, "0")}:00` : `${h % 12 || 12}${h % 24 < 12 ? "am" : "pm"}`);
  const comments: any[] = data.comments;
  const waiting = comments.filter((c) => c.status === "new" || c.status === "drafted" || c.status === "failed");
  const lined = comments.filter((c) => c.status === "scheduled").sort((a, b) => (a.sendAt ?? "").localeCompare(b.sendAt ?? ""));
  const done = comments.filter((c) => c.status === "sent" || c.status === "skipped");
  const shown = tab === "waiting" ? waiting : tab === "scheduled" ? lined : done;
  const name = (channel: string) => data.platforms.find((p: any) => p.channel === channel)?.name ?? channel;
  const textOf = (c: any) => texts[c.id] ?? c.draft ?? "";

  const save = async (patch: Record<string, unknown>, confirm = "") => {
    if (confirm && !(await ask(confirm, true))) return;
    setError("");
    try {
      const next = await api("reply-settings", { method: "PUT", body: patch });
      setData((d: any) => ({ ...d, settings: next, platforms: d.platforms.map((p: any) => ({ ...p, mode: next.modes[p.channel] })) }));
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const setMode = (p: any, mode: string) => save({ modes: { [p.channel]: mode } }, mode === "auto" ? `Let Ripple answer comments on ${p.name} on its own? Each answer goes out ${s.delayMinutes} minutes after the comment, between ${hour(s.fromHour)} and ${hour(s.toHour)}, without anyone reading it first. Complaints and anything that looks like spam are still left for a person.` : "");
  const act = async (id: string, what: string, body: Record<string, unknown> = {}, method = "POST") => {
    setBusy(`${id}:${what}`);
    setError("");
    try {
      await api(what ? `replies/${id}/${what}` : `replies/${id}`, { method, body });
      setTexts((t) => { const { [id]: _gone, ...rest } = t; return rest; });
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
    load();
  };
  const check = async () => {
    setBusy("check");
    setError("");
    try {
      const out = await api("replies/check", { method: "POST" });
      setData(out);
      if (out.errors?.length) setError(out.errors.join(" "));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };

  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Replies</h1>
          <p className="sub">Comments on your posts, each with an answer Crest wrote in your brand's voice. Send them yourself, line them up, or let a platform answer on its own.</p>
        </div>
        <div className="row" style={{ flex: "none" }}>
          {data.checked && <span className="small muted">Checked {fmtStamp(data.checked.at, h24)}</span>}
          <button className="btn sm" onClick={check} disabled={busy === "check"}>{busy === "check" ? "Checking…" : "Check for comments"}</button>
        </div>
      </div>
      {error && <div className="note bad" role="alert">{error}</div>}
      {!data.hasModel && <div className="note warn">No model is connected, so comments arrive without a drafted answer. <Link href="/connections">Connect one</Link> to have Crest write them.</div>}

      <section className="card">
        <div className="card-head"><div><h2>How each platform is answered</h2><span className="small muted">Comments are looked for every 15 minutes on posts from the last {s.watchDays} days.</span></div></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Platform</th><th>Answers</th><th /></tr></thead>
            <tbody>
              {data.platforms.map((p: any) => (
                <tr key={p.channel}>
                  <td><b>{p.name}</b></td>
                  <td>
                    {!p.canReply ? <span className="small muted">TikTok gives apps no way to read or answer comments. Answer those in the TikTok app.</span> : (
                      <div className="seg pill" role="group" aria-label={`How ${p.name} comments are answered`}>
                        {[["off", "Off"], ["draft", "Draft for me"], ["auto", "Send on its own"]].map(([id, label]) => <button key={id} type="button" className={p.mode === id ? "on" : ""} aria-pressed={p.mode === id} disabled={!p.connected && id !== "off"} onClick={() => p.mode !== id && setMode(p, id)}>{label}</button>)}
                      </div>
                    )}
                  </td>
                  <td className="small muted">{!p.connected ? <Link href="/connections">Not connected</Link> : p.mode === "auto" && s.autoBy?.[p.channel] ? `Switched on by ${s.autoBy[p.channel].email || "an admin"}, ${fmtStamp(s.autoBy[p.channel].at, h24)}` : p.channel === "x" ? "X's search reaches back 7 days and needs a plan that includes it." : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row" style={{ marginTop: 14, alignItems: "flex-end" }}>
          <label className="field-lite">Wait before sending
            <select value={s.delayMinutes} onChange={(e) => save({ delayMinutes: Number(e.target.value) })}>{[0, 2, 5, 10, 20, 30, 60, 120].map((m) => <option key={m} value={m}>{m === 0 ? "No wait" : m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? "s" : ""}`}</option>)}</select>
          </label>
          <label className="field-lite">Send between
            <select value={s.fromHour} onChange={(e) => save({ fromHour: Number(e.target.value) })}>{HOURS.slice(0, 24).map((h) => <option key={h} value={h}>{hour(h)}</option>)}</select>
          </label>
          <label className="field-lite">and
            <select value={s.toHour} onChange={(e) => save({ toHour: Number(e.target.value) })}>{HOURS.slice(1).map((h) => <option key={h} value={h}>{h === 24 ? "midnight" : hour(h)}</option>)}</select>
          </label>
          <label className="field-lite">Watch posts for
            <select value={s.watchDays} onChange={(e) => save({ watchDays: Number(e.target.value) })}>{[3, 7, 14, 30, 60].map((d) => <option key={d} value={d}>{d} days</option>)}</select>
          </label>
        </div>
        <label className="field" style={{ marginTop: 14 }}>How replies should sound, and anything they must or must not say
          <textarea rows={3} value={guidance ?? s.guidance} placeholder="e.g. Warm and short, first names, one emoji at most. Never quote prices; send people to the link. Orders and refunds go to help@ourbrand.com." onChange={(e) => setGuidance(e.target.value)} />
        </label>
        {guidance !== null && guidance !== s.guidance && <div className="row" style={{ marginTop: 8 }}><button className="btn sm primary" onClick={async () => { await save({ guidance }); setGuidance(null); }}>Save</button><button className="btn ghost sm" onClick={() => setGuidance(null)}>Cancel</button></div>}
        <p className="small muted" style={{ marginTop: 10 }}>Times are in your brand's time zone (set in Profiles). Scheduled and automatic answers only go out inside these hours; an answer written at night waits for the morning.</p>
      </section>

      <section className="card">
        <div className="card-head">
          <div className="seg" role="group" aria-label="Which comments to show">
            <button type="button" className={tab === "waiting" ? "on" : ""} aria-pressed={tab === "waiting"} onClick={() => setTab("waiting")}>To answer<span>{waiting.length}</span></button>
            <button type="button" className={tab === "scheduled" ? "on" : ""} aria-pressed={tab === "scheduled"} onClick={() => setTab("scheduled")}>Lined up<span>{lined.length}</span></button>
            <button type="button" className={tab === "done" ? "on" : ""} aria-pressed={tab === "done"} onClick={() => setTab("done")}>Done<span>{done.length}</span></button>
          </div>
          {tab === "done" && done.length > 0 && <button className="btn ghost sm" onClick={async () => { if (await ask("Clear the answered and skipped comments from this list? They stay on the platforms.", true)) { await api("replies/clear", { body: { which: "done" } }); load(); } }}>Clear</button>}
        </div>
        {shown.length === 0 ? (
          <p className="small muted" style={{ margin: 0 }}>{tab === "waiting" ? (comments.length ? "All caught up." : "No comments yet. They show up here within 15 minutes of being left on a post that Ripple sent.") : tab === "scheduled" ? "Nothing is lined up to send." : "Nothing here yet."}</p>
        ) : (
          <div className="stack">
            {shown.map((c) => (
              <div key={c.id} className="card inner comment">
                <div className="row">
                  <span className={`tag ${STATUS[c.status]?.[1]}`}>{STATUS[c.status]?.[0]}</span>
                  <span className={`tag ${KIND[c.kind]?.[1] ?? ""}`}>{KIND[c.kind]?.[0] ?? c.kind}</span>
                  <b>{c.author || "Someone"}</b><span className="small muted">on {name(c.channel)} · {fmtStamp(c.at, h24)}</span>
                </div>
                <div className="comment-text">{c.text}</div>
                {c.held && <span className="small muted">{c.held}</span>}
                {c.error && <div className="note bad">{c.error}</div>}
                {c.status === "sent" ? (
                  <p className="small" style={{ margin: 0 }}><b>Answered{c.sentBy === "Ripple" ? " by Ripple on its own" : c.sentBy && c.sentBy !== "scheduled" ? ` by ${c.sentBy}` : ""}, {fmtStamp(c.sentAt, h24)}:</b> {c.draft}</p>
                ) : c.status === "skipped" ? (
                  <div className="row"><button className="btn sm" onClick={() => act(c.id, "redraft")} disabled={!data.hasModel}>Write a reply after all</button></div>
                ) : (
                  <>
                    <textarea rows={2} value={textOf(c)} placeholder="Write the reply" aria-label="Reply" onChange={(e) => setTexts({ ...texts, [c.id]: e.target.value })} />
                    {c.status === "scheduled" && <span className="small muted">{c.auto ? "Ripple will send this on its own" : "Lined up to send"} at <b style={{ color: "var(--ink)" }}>{fmtStamp(c.sendAt, h24)}</b>.</span>}
                    <div className="row">
                      <button className="btn sm primary" disabled={!textOf(c).trim() || !!busy} onClick={() => act(c.id, "send", { text: textOf(c) })}>{busy === `${c.id}:send` ? "Sending…" : "Send now"}</button>
                      {c.status === "scheduled"
                        ? <button className="btn sm" disabled={!!busy} onClick={() => act(c.id, "hold")}>Hold it</button>
                        : <>
                            <button className="btn sm" disabled={!textOf(c).trim() || !!busy} title="Sends inside your sending hours, after the wait you set" onClick={() => act(c.id, "schedule", { text: textOf(c), at: times[c.id] ? new Date(times[c.id]).toISOString() : undefined })}>{times[c.id] ? "Schedule" : "Send in sending hours"}</button>
                            <input type="datetime-local" value={times[c.id] ?? ""} min={boxTime(new Date().toISOString())} onChange={(e) => setTimes({ ...times, [c.id]: e.target.value })} aria-label="Or pick a time" style={{ width: 210 }} />
                          </>}
                      <button className="btn sm" disabled={!data.hasModel || !!busy} onClick={async () => { const hint = await askText("How should Crest change it? Leave empty to just try again, or say what to change: shorter, friendlier, mention the sale ends Friday."); if (hint !== null) act(c.id, "redraft", { hint }); }}>{busy === `${c.id}:redraft` ? "Writing…" : "Rewrite"}</button>
                      <button className="btn ghost sm" disabled={!!busy} onClick={() => act(c.id, "skip")}>Skip</button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
