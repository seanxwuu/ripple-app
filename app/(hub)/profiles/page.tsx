"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, hourLabel, use24h } from "@/components/client";
import { Thinking } from "@/components/Mark";
import TimeZonePicker from "@/components/TimeZonePicker";

// Who is posting: the brand, and a profile for each platform. Everything Crest
// writes (shots, captions, hashtags, replies) starts from what is on this page.

export default function ProfilesPage() {
  const [data, setData] = useState<any>(null);
  const [h24] = use24h();
  const [error, setError] = useState("");
  const [brand, setBrand] = useState<any>(null);
  const [profiles, setProfiles] = useState<any>(null);
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState("");
  const load = () => api("brand").then((d) => { setData(d); setBrand(d.brand); setProfiles(d.profiles); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  if (!data || !brand || !profiles) return <div className="stack"><div className="head"><h1>Profiles</h1></div>{error ? <div className="note bad">{error}</div> : <Thinking>Loading…</Thinking>}</div>;
  const can = data.canManage;
  const changeBrand = (patch: Record<string, unknown>) => { setBrand({ ...brand, ...patch }); setSaved({ ...saved, brand: false }); };
  const change = (id: string, patch: Record<string, unknown>) => { setProfiles({ ...profiles, [id]: { ...profiles[id], ...patch } }); setSaved({ ...saved, [id]: false }); };
  const save = async (id: string) => {
    setBusy(id);
    setError("");
    try {
      if (id === "brand") setBrand(await api("brand", { method: "PUT", body: brand }));
      else setProfiles({ ...profiles, [id]: await api(`profiles/${id}`, { method: "PUT", body: profiles[id] }) });
      setSaved({ ...saved, [id]: true });
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };
  const SaveButton = ({ id }: { id: string }) => <button className="btn sm primary" disabled={!can || busy === id || saved[id] !== false} onClick={() => save(id)}>{busy === id ? "Saving…" : saved[id] ? "Saved" : "Save"}</button>;

  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Profiles</h1>
          <p className="sub">Your brand, and how it shows up on each platform. Crest reads this before it writes a shot, a caption, a hashtag or a reply, so the same brand sounds right in five different places.</p>
        </div>
      </div>
      {error && <div className="note bad" role="alert">{error}</div>}
      {!can && <div className="note info">Only the workspace owner or an admin can change profiles.</div>}

      <section className="card">
        <div className="card-head"><h2>The brand</h2><SaveButton id="brand" /></div>
        <div className="cols">
          <div className="stack">
            <label className="field">Name<input value={brand.name} disabled={!can} placeholder="What the channel is called" onChange={(e) => changeBrand({ name: e.target.value })} /></label>
            <label className="field">What the channel is about<textarea rows={4} value={brand.about} disabled={!can} placeholder="e.g. Small-batch cold brew from Portland. We post how it's made, new flavours, and the people behind the bar." onChange={(e) => changeBrand({ about: e.target.value })} /></label>
            <label className="field">Link captions may point to<input value={brand.link} disabled={!can} placeholder="https://yoursite.com or your link-in-bio page" onChange={(e) => changeBrand({ link: e.target.value })} /></label>
          </div>
          <div className="stack">
            <label className="field">Who watches<textarea rows={3} value={brand.audience} disabled={!can} placeholder="e.g. 20 to 35, coffee people, mostly US west coast. They like process videos and dislike being sold to." onChange={(e) => changeBrand({ audience: e.target.value })} /></label>
            <label className="field">How it sounds<textarea rows={3} value={brand.voice} disabled={!can} placeholder="e.g. Dry, friendly, short sentences. No exclamation marks. Never says 'elevate'." onChange={(e) => changeBrand({ voice: e.target.value })} /></label>
            <div className="field">Time zone<TimeZonePicker value={brand.timeZone} onChange={(timeZone: string) => changeBrand({ timeZone })} /><span className="small muted">Best times, sending hours and the Insights grid all use this. Pick where most of your audience is.</span></div>
          </div>
        </div>
      </section>

      <div className="plat-grid">
        {data.platforms.map((p: any) => {
          const profile = profiles[p.id];
          return (
            <section key={p.id} className="card">
              <div className="card-head">
                <div><h2>{p.name}</h2><span className="small muted">{p.format}</span></div>
                <SaveButton id={p.id} />
              </div>
              <div className="stack">
                <div className="row">
                  {p.ready ? <span className="tag good">Connected{p.account ? ` as ${p.account}` : ""}</span> : <Link className="tag warn" href="/connections" title={p.todo}>Not connected · set up</Link>}
                  {!p.canReply && <span className="tag" title="TikTok gives apps no way to read or answer comments">No comment replies</span>}
                </div>
                <label className="field">Handle<input value={profile.handle} disabled={!can} placeholder="yourbrand" onChange={(e) => change(p.id, { handle: e.target.value })} /></label>
                <label className="field">How captions differ here<textarea rows={2} value={profile.style} disabled={!can} placeholder={p.id === "tiktok" ? "e.g. Looser, lower-case, in on the joke." : p.id === "youtube" ? "e.g. Plain and searchable. Say what the video shows." : p.id === "x" ? "e.g. One dry line. No hashtags unless it's a launch." : "Leave empty to use the brand's usual voice."} onChange={(e) => change(p.id, { style: e.target.value })} /></label>
                <label className="field">Hashtags that always go on<input value={profile.hashtags} disabled={!can} placeholder="#coldbrew #portland" onChange={(e) => change(p.id, { hashtags: e.target.value })} /></label>
                <div className="row" style={{ alignItems: "flex-end" }}>
                  <label className="field-lite">Crest may add up to
                    <select value={profile.maxHashtags} disabled={!can} onChange={(e) => change(p.id, { maxHashtags: Number(e.target.value) })}>{[0, 1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30].map((n) => <option key={n} value={n}>{n} more hashtag{n === 1 ? "" : "s"}</option>)}</select>
                  </label>
                  {(p.id === "tiktok" || p.id === "youtube") && (
                    <label className="field-lite">New posts are
                      <select value={profile.privacy} disabled={!can} onChange={(e) => change(p.id, { privacy: e.target.value })}><option value="public">Public</option>{p.id === "youtube" && <option value="unlisted">Unlisted</option>}<option value="private">Private</option></select>
                    </label>
                  )}
                </div>
                {(p.id === "tiktok" || p.id === "youtube") && <p className="small muted" style={{ margin: 0 }}>{p.id === "tiktok" ? "Until TikTok has audited your app, it only lets posts go out private, whatever is chosen here." : "Until Google has verified your project, uploads through it are locked to private."}</p>}
                <p className="small muted" style={{ margin: 0 }}><b>Best times:</b> {p.times.slots.map((s: any) => `${s.dayName.slice(0, 3)} ${hourLabel(s.hour, h24)}`).join(" · ")} <span title={p.times.basis === "history" ? "" : `${p.times.posts} of ${p.times.need} scored posts so far`}>({p.times.basis === "history" ? `from your ${p.times.posts} posts` : "starting points, until there are enough posts"})</span></p>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
