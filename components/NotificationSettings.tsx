"use client";

import { useEffect, useState } from "react";
import { api } from "./client";

// What to be told about, and where.
const KINDS: [string, string][] = [["question", "A question"], ["lead", "Someone who wants to buy or work with you"], ["complaint", "A complaint"], ["praise", "Praise"], ["spam", "Spam"], ["other", "Anything else"]];

export default function NotificationSettings() {
  const [s, setS] = useState<any>(null);
  const [note, setNote] = useState("");
  useEffect(() => { api("notifications").then((d) => setS(d.settings)).catch(() => {}); }, []);
  if (!s) return null;
  const save = async (patch: Record<string, unknown>) => {
    setS({ ...s, ...patch });
    try { setS(await api("notify-settings", { method: "PUT", body: { ...s, ...patch } })); setNote(""); } catch (e) { setNote((e as Error).message); }
  };
  const all = KINDS.every(([k]) => s.replies[k]);
  return (
    <section className="card" style={{ maxWidth: 620 }}>
      <div className="card-head"><h2>Notifications</h2></div>
      <div className="stack">
        <div>
          <div className="small-head" style={{ marginBottom: 6 }}>Where</div>
          <label className="switch" style={{ display: "flex", marginBottom: 8 }}><input type="checkbox" checked={s.inApp} onChange={(e) => save({ inApp: e.target.checked })} /><i /><span>In Ripple (the bell in the side bar)</span></label>
          {s.slackConnected && <label className="switch" style={{ display: "flex" }}><input type="checkbox" checked={s.slack} onChange={(e) => save({ slack: e.target.checked })} /><i /><span>Slack</span></label>}
        </div>
        <div>
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}><span className="small-head">Tell me when a comment is</span><button className="btn ghost sm" onClick={() => save({ replies: Object.fromEntries(KINDS.map(([k]) => [k, !all])) })}>{all ? "Untick all" : "Tick all"}</button></div>
          <div className="check-grid">
            {KINDS.map(([k, label]) => <label key={k} className="row small"><input type="checkbox" checked={s.replies[k]} onChange={(e) => save({ replies: { ...s.replies, [k]: e.target.checked } })} /> {label}</label>)}
          </div>
        </div>
        <div>
          <div className="small-head" style={{ marginBottom: 6 }}>Also tell me when</div>
          <div className="stack" style={{ gap: 6 }}>
            <label className="row small"><input type="checkbox" checked={s.autoSent} onChange={(e) => save({ autoSent: e.target.checked })} /> Crest sends a reply on its own</label>
            <label className="row small"><input type="checkbox" checked={s.needsReview} onChange={(e) => save({ needsReview: e.target.checked })} /> Crest drafted a reply but was not sure enough to send it</label>
            <label className="row small"><input type="checkbox" checked={s.failures} onChange={(e) => save({ failures: e.target.checked })} /> A post, a reply or a generation fails</label>
          </div>
        </div>
        <p className="small muted">Complaints are never answered automatically, so keep them ticked if auto-reply is on. These settings are shared by everyone in this workspace.</p>
        {note && <p className="small" style={{ color: "var(--bad)" }}>{note}</p>}
      </div>
    </section>
  );
}
