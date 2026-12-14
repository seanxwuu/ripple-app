"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, useKept, fmtStamp, use24h } from "@/components/client";
import PostCalendar from "@/components/PostCalendar";
import CrestToggle, { useCrest } from "@/components/CrestToggle";
import PostPreview from "@/components/PostPreview";
import { ask } from "@/components/ask";
import Thumb from "@/components/Thumb";

const STATUS: Record<string, [string, string]> = {
  draft: ["Draft", "warn"],
  scheduled: ["Scheduled", ""],
  posting: ["Sending…", "warn"],
  posted: ["Posted", "good"],
  partial: ["Partly posted", "warn"],
  failed: ["Failed", "bad"],
  missed: ["Missed", "bad"],
};
const count = (text: string, channel: string) => (channel === "x" ? [...text.replace(/https?:\/\/\S+/g, "x".repeat(23))].length : [...text].length);
/** A date as the value a date-and-time box takes, in the browser's own time zone. */
const boxTime = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

export default function PostsPage() {
  const [data, setData] = useState<any>(null);
  const [library, setLibrary] = useState<any[]>([]);
  const [h24] = use24h();
  const when = (iso: string) => fmtStamp(iso, h24);

  // The post being written. `editing` is the id of a draft or scheduled post that was opened to change.
  const [editing, setEditing] = useState("");
  const [text, setText] = useKept("posts:text", "");
  const [texts, setTexts] = useKept<Record<string, string>>("posts:texts", {});
  const [title, setTitle] = useKept("posts:title", "");
  const [mediaId, setMediaId] = useKept("posts:media", "");
  const [channels, setChannels] = useState<string[]>([]);
  const [tab, setTab] = useState("all");
  const [timing, setTiming] = useState<"now" | "best" | "pick">("best");
  const [at, setAt] = useState("");
  const [slot, setSlot] = useState<any>(null);
  const [picking, setPicking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [brief, setBrief] = useKept("posts:brief", "");
  const [crest, setCrest] = useCrest("posts");
  const [view, setView] = useState("");
  const [listView, setListView] = useState<"drafts" | "calendar" | "sent">("drafts");
  const [openPost, setOpenPost] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useKept<{ text: string; bad?: boolean } | null>("posts:note", null);

  const loadLibrary = () => api("media").then((d) => setLibrary(d.items)).catch(() => {});
  const load = () => api("posts").then((d) => { setData(d); return d; }).catch((e) => { setNote({ text: e.message, bad: true }); return null; });
  useEffect(() => {
    loadLibrary();
    load().then((d) => {
      if (!d) return;
      setChannels(d.channels.filter((c: any) => c.ready).map((c: any) => c.id));
      if (!d.posts.some((p: any) => p.status === "draft")) setListView("calendar");
      // Opened from the Studio with a video to post.
      const from = new URLSearchParams(window.location.search).get("media");
      if (from) { setMediaId(from); window.history.replaceState(null, "", "/posts"); }
    });
  }, []);
  // Keep the list fresh while something is scheduled or sending.
  useEffect(() => {
    if (!data?.posts.some((p: any) => p.status === "scheduled" || p.status === "posting")) return;
    const timer = setInterval(load, data.posts.some((p: any) => p.status === "posting") ? 4000 : 20000);
    return () => clearInterval(timer);
  }, [data]);
  // The best time follows the platforms picked.
  const channelKey = channels.join(",");
  useEffect(() => {
    if (timing !== "best" || !channels.length) return;
    api(`posts/slot?channels=${channelKey}`).then(setSlot).catch(() => setSlot(null));
  }, [timing, channelKey]);

  const names = useMemo(() => Object.fromEntries((data?.channels ?? []).map((c: any) => [c.id, c.name])) as Record<string, string>, [data]);
  if (!data) return <div className="stack"><div className="head"><h1>Posts</h1></div>{note && <div className="note bad">{note.text}</div>}</div>;

  const chosen = library.find((m) => m.id === mediaId);
  const captionOf = (channel: string) => (texts[channel]?.trim() ? texts[channel] : text);
  const over = channels.filter((c) => count(captionOf(c), c) > data.limits[c]);
  const shownView = view && channels.includes(view) ? view : channels[0] ?? "tiktok";
  const hasWords = Boolean(text.trim() || channels.some((c) => texts[c]?.trim()));
  const canSend = channels.length > 0 && (hasWords || chosen) && !over.length && !busy && !data.off;
  const drafts = data.posts.filter((p: any) => p.status === "draft");
  const sent = data.posts.filter((p: any) => !["draft", "scheduled", "posting"].includes(p.status));
  const picked = data.posts.find((p: any) => p.id === openPost);
  const posting = data.posts.filter((p: any) => p.status === "posting");

  const clear = () => { setEditing(""); setText(""); setTexts({}); setTitle(""); setMediaId(""); setAt(""); setTab("all"); setBrief(""); };
  const fields = () => ({ text, texts: Object.fromEntries(channels.map((c) => [c, texts[c] ?? ""])), title, mediaId, channels });

  const uploadMedia = async (f?: File) => {
    if (!f) return;
    setUploading(true);
    setNote(null);
    try {
      const res = await fetch(`/api/media?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
      const item = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(item.error || `Upload failed (${res.status}).`);
      await loadLibrary();
      setMediaId(item.id);
      setPicking(false);
    } catch (e) {
      setNote({ text: (e as Error).message, bad: true });
    }
    setUploading(false);
  };

  const write = async () => {
    setBusy("write");
    setNote(null);
    try {
      const out = await api("posts/draft", { body: { brief, channels, mediaId } });
      setText(out.text);
      setTexts(out.texts);
      if (out.title) setTitle(out.title);
      setTab(channels[0] ?? "all");
    } catch (e) {
      setNote({ text: (e as Error).message, bad: true });
    }
    setBusy("");
  };

  const submit = async (mode: "now" | "schedule" | "draft") => {
    const list = channels.map((c) => names[c]).join(", ");
    const time = timing === "best" ? slot?.at : at ? new Date(at).toISOString() : "";
    if (mode === "schedule" && !time) return setNote({ text: "Pick a date and time to schedule for.", bad: true });
    if (mode === "now" && !(await ask(`Post this to ${list} now? It goes out straight away.`, true))) return;
    if (mode === "schedule" && !(await ask(`Schedule this for ${when(time)} on ${list}?`, true))) return;
    setBusy(mode);
    setNote(null);
    try {
      const body = { ...fields(), mode, scheduledAt: mode === "schedule" ? time : mode === "draft" && timing !== "now" ? time || undefined : undefined, slotReason: timing === "best" ? slot?.reason : undefined };
      if (editing) {
        await api(`posts/${editing}`, { method: "PUT", body });
        if (mode !== "draft") await api(`posts/${editing}/approve`, { body: mode === "now" ? { now: true } : { scheduledAt: time, slotReason: body.slotReason } });
      } else await api("posts", { body });
      setNote({ text: mode === "draft" ? "Saved as a draft." : mode === "schedule" ? `Scheduled for ${when(time)}.` : `Sending to ${list}. This can take a few minutes for a video; the list below updates as each platform confirms.` });
      clear();
      setListView(mode === "draft" ? "drafts" : mode === "now" ? "sent" : "calendar");
      load();
    } catch (e) {
      setNote({ text: (e as Error).message, bad: true });
    }
    setBusy("");
  };

  const open = (p: any) => {
    setEditing(p.id); setText(p.text); setTexts(p.texts ?? {}); setTitle(p.title ?? ""); setMediaId(p.mediaId ?? ""); setChannels(p.channels);
    if (p.scheduledAt && Date.parse(p.scheduledAt) > Date.now()) { setTiming("pick"); setAt(boxTime(p.scheduledAt)); }
    setTab("all");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const act = async (path: string, method: string, message: string, body?: unknown) => {
    if (message && !(await ask(message, true))) return;
    setNote(null);
    try {
      await api(path, { method, body });
    } catch (e) {
      setNote({ text: (e as Error).message, bad: true });
    }
    load();
  };

  const Results = ({ p }: { p: any }) => (
    <div className="chips">
      {p.channels.map((c: string) => {
        const r = p.results?.[c];
        if (!r) return <span key={c} className="tag">{names[c] ?? c}</span>;
        return r.ok
          ? <a key={c} className="tag good" href={r.url || undefined} target="_blank" rel="noreferrer" title={r.note || "Open the post"}>{names[c] ?? c} ↗{r.note ? " *" : ""}</a>
          : r.pending ? <span key={c} className="tag warn" title={r.note}>{names[c] ?? c}: waiting for your browser</span>
          : <span key={c} className="tag bad" title={r.error}>{names[c] ?? c}: failed</span>;
      })}
    </div>
  );
  const Problems = ({ p }: { p: any }) => {
    const lines = p.channels.flatMap((c: string) => { const r = p.results?.[c]; return r?.error ? [`${names[c]}: ${r.error}`] : r?.note ? [`${names[c]}: ${r.note}`] : []; });
    return lines.length ? <div className="small muted" style={{ marginTop: 4 }}>{lines.map((l: string) => <div key={l}>{l}</div>)}</div> : null;
  };

  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Posts</h1>
          <p className="sub">One video, a caption for each platform, sent to all of them at the same moment: now, at the best time, or held as a draft until you approve it.</p>
        </div>
      </div>
      {data.off && <div className="note info">Posting is switched off in the public demo.</div>}
      {!data.channels.some((c: any) => c.ready) && <div className="note warn">No platform is connected yet. <Link href="/connections">Connect TikTok, Instagram, YouTube, Facebook or X</Link> to post. You can still write and save drafts.</div>}
      {note && <div className={`note ${note.bad ? "bad" : "info"}`} role="status">{note.text}</div>}
      {posting.length > 0 && <div className="note info" role="status">Sending {posting.length === 1 ? "a post" : `${posting.length} posts`} now. Videos take a minute or two to upload and process.</div>}

      <div className="cols cols-even">
        <section className="card">
          <div className="card-head">
            <h2>{editing ? "Change this post" : "New post"}</h2>
            <div className="row" style={{ flex: "none" }}>
              {editing && <button className="btn ghost sm" onClick={clear}>Stop editing</button>}
              <CrestToggle on={crest} onChange={setCrest} />
            </div>
          </div>
          <div className="stack">
            <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
              <Thumb item={chosen} size={64} />
              <div style={{ display: "grid", gap: 6, minWidth: 0 }}>
                <b>{chosen ? chosen.name : "No video yet"}</b>
                <span className="small muted">{chosen ? `${chosen.kind === "video" ? "Video" : "Picture"}${chosen.seconds ? ` · ${Math.round(chosen.seconds)}s` : ""}${chosen.width ? ` · ${chosen.width}×${chosen.height}` : ""}` : "TikTok, Reels and Shorts need a video. Facebook and X can go out with words alone."}</span>
                <div className="row">
                  <button className="btn sm" onClick={() => setPicking(!picking)}>{picking ? "Close" : chosen ? "Change" : "Choose from the Studio"}</button>
                  <label className="btn sm" style={{ display: "inline-flex", alignItems: "center" }}>{uploading ? "Uploading…" : "Upload"}<input type="file" accept="video/mp4,video/quicktime,video/webm,image/jpeg,image/png" hidden disabled={uploading} onChange={(e) => uploadMedia(e.target.files?.[0])} /></label>
                  {chosen && <button className="btn ghost sm" onClick={() => setMediaId("")}>Remove</button>}
                  <Link className="btn ghost sm" href="/studio" style={{ display: "inline-flex", alignItems: "center" }}>Make one in the Studio</Link>
                </div>
              </div>
            </div>
            {picking && (
              <div className="media-grid" style={{ maxHeight: 320, overflowY: "auto" }}>
                {library.filter((m) => m.kind !== "audio").map((m) => (
                  <button key={m.id} type="button" className={`media-tile ${m.id === mediaId ? "on" : ""}`} onClick={() => { setMediaId(m.id); setPicking(false); }}>
                    <Thumb item={m} size={84} /><span>{m.name}</span>
                  </button>
                ))}
                {!library.some((m) => m.kind !== "audio") && <p className="small muted">The Studio library is empty. Upload a video here, or make one in the Studio.</p>}
              </div>
            )}

            <div>
              <div className="field-lite" style={{ marginBottom: 6 }}>Post to</div>
              <div className="chips">
                {data.channels.map((c: any) => (
                  <button key={c.id} type="button" className={`chip ${channels.includes(c.id) ? "on" : ""}`} aria-pressed={channels.includes(c.id)} title={c.ready ? (c.account ? `Posting as ${c.account}` : "") : c.todo}
                    onClick={() => setChannels(channels.includes(c.id) ? channels.filter((x) => x !== c.id) : data.channels.map((x: any) => x.id).filter((x: string) => x === c.id || channels.includes(x)))}>
                    {c.name}{!c.ready && " (not connected)"}
                  </button>
                ))}
              </div>
              {channels.some((c) => !data.channels.find((x: any) => x.id === c)?.ready) && <p className="small muted" style={{ marginTop: 6 }}>A platform that is not connected can be part of a draft, but has to be <Link href="/connections">connected</Link> before the post goes out.</p>}
            </div>

            {crest && (
              <div className="assist">
                <label className="field-lite">What is this post about?
                  <textarea rows={2} value={brief} placeholder={chosen?.prompt ? "Leave empty to write from the video's own prompt, or add what to say." : "e.g. Our new cold brew is in stores Friday. Light, a bit playful."} onChange={(e) => setBrief(e.target.value)} />
                </label>
                <div className="row">
                  <button className="btn sm primary" onClick={write} disabled={busy === "write" || (!brief.trim() && !chosen?.prompt) || !data.hasModel}>{busy === "write" ? "Writing…" : "Write a caption for each platform"}</button>
                  <span className="small muted">{data.hasModel ? "In your brand's voice, with each profile's hashtags and what Insights has learned." : <>Needs a model. <Link href="/connections">Connect one</Link>.</>}</span>
                </div>
              </div>
            )}

            <div>
              <div className="seg pill" role="tablist" aria-label="Which caption to edit" style={{ flexWrap: "wrap" }}>
                <button type="button" role="tab" aria-selected={tab === "all"} className={tab === "all" ? "on" : ""} onClick={() => setTab("all")}>Everywhere</button>
                {channels.map((c) => <button key={c} type="button" role="tab" aria-selected={tab === c} className={tab === c ? "on" : ""} onClick={() => { setTab(c); setView(c); }}>{names[c]}{texts[c]?.trim() ? " •" : ""}</button>)}
              </div>
              {tab === "all" ? (
                <label className="field" style={{ marginTop: 8 }}>Caption
                  <textarea rows={6} value={text} placeholder="The caption that goes out on every platform that has no version of its own." onChange={(e) => setText(e.target.value)} />
                </label>
              ) : (
                <label className="field" style={{ marginTop: 8 }}>Caption on {names[tab]} <span className={`small ${count(captionOf(tab), tab) > data.limits[tab] ? "" : "muted"}`} style={count(captionOf(tab), tab) > data.limits[tab] ? { color: "var(--bad)" } : undefined}>{count(captionOf(tab), tab).toLocaleString()} / {data.limits[tab].toLocaleString()}</span>
                  <textarea rows={6} value={texts[tab] ?? ""} placeholder={text.trim() ? `Uses the caption from Everywhere. Write here to give ${names[tab]} its own.` : `Write ${names[tab]}'s caption.`} onChange={(e) => setTexts({ ...texts, [tab]: e.target.value })} />
                </label>
              )}
              {channels.includes("youtube") && (
                <label className="field" style={{ marginTop: 8 }}>YouTube title <span className="small muted">{[...title].length} / {data.titleLimit}</span>
                  <input value={title} maxLength={data.titleLimit} placeholder="Says what the video is. Without one, the caption's first line is used." onChange={(e) => setTitle(e.target.value)} />
                </label>
              )}
              {over.length > 0 && <div className="note bad" style={{ marginTop: 8 }}>Too long for {over.map((c) => names[c]).join(", ")}. Shorten it, or give that platform a shorter caption of its own.</div>}
            </div>

            <div>
              <div className="field-lite" style={{ marginBottom: 6 }}>When</div>
              <div className="seg" role="group" aria-label="When to post">
                <button type="button" className={timing === "best" ? "on" : ""} aria-pressed={timing === "best"} onClick={() => setTiming("best")}>Best time</button>
                <button type="button" className={timing === "pick" ? "on" : ""} aria-pressed={timing === "pick"} onClick={() => setTiming("pick")}>Pick a time</button>
                <button type="button" className={timing === "now" ? "on" : ""} aria-pressed={timing === "now"} onClick={() => setTiming("now")}>Now</button>
              </div>
              {timing === "best" && <p className="small muted" style={{ marginTop: 8 }}>{slot ? <><b style={{ color: "var(--ink)" }}>{when(slot.at)}</b>. {slot.reason}</> : channels.length ? "Working out the best time…" : "Pick a platform first."}</p>}
              {timing === "pick" && <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} style={{ marginTop: 8, maxWidth: 260 }} aria-label="Date and time to post" />}
            </div>

            <div className="row">
              {timing === "now"
                ? <button className="btn primary" disabled={!canSend} onClick={() => submit("now")}>{busy === "now" ? "Sending…" : `Post now to ${channels.length} ${channels.length === 1 ? "platform" : "platforms"}`}</button>
                : <button className="btn primary" disabled={!canSend || (timing === "best" ? !slot : !at)} onClick={() => submit("schedule")}>{busy === "schedule" ? "Scheduling…" : "Schedule"}</button>}
              <button className="btn" disabled={!channels.length || !!busy || (!hasWords && !chosen)} onClick={() => submit("draft")}>{busy === "draft" ? "Saving…" : editing ? "Save draft" : "Save as draft"}</button>
            </div>
          </div>
        </section>

        <section className="card preview-card tall">
          <div className="card-head">
            <h2>Preview</h2>
            <div className="seg pill" role="group" aria-label="Which platform to preview">
              {(channels.length ? channels : ["tiktok"]).map((c) => <button key={c} type="button" className={shownView === c ? "on" : ""} aria-pressed={shownView === c} onClick={() => setView(c)}>{names[c] ?? c}</button>)}
            </div>
          </div>
          <div className="preview-stage">
            <PostPreview view={shownView} text={captionOf(shownView)} title={title} media={chosen && chosen.kind !== "audio" ? { id: chosen.id, kind: chosen.kind } : null} account={data.channels.find((c: any) => c.id === shownView)?.account ?? ""} />
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <div className="seg" role="group" aria-label="Which posts to show">
            <button type="button" className={listView === "drafts" ? "on" : ""} aria-pressed={listView === "drafts"} onClick={() => setListView("drafts")}>To approve<span>{drafts.length}</span></button>
            <button type="button" className={listView === "calendar" ? "on" : ""} aria-pressed={listView === "calendar"} onClick={() => setListView("calendar")}>Calendar</button>
            <button type="button" className={listView === "sent" ? "on" : ""} aria-pressed={listView === "sent"} onClick={() => setListView("sent")}>Sent<span>{sent.length}</span></button>
          </div>
          {listView === "sent" && sent.some((p: any) => p.status === "failed" || p.status === "missed") && <button className="btn ghost sm" onClick={() => act("posts/clear", "POST", "Clear the failed and missed posts from this list? Posts that went out stay, since Insights learns from them.")}>Clear failed</button>}
        </div>

        {listView === "drafts" && (
          drafts.length === 0 ? <p className="small muted">Nothing is waiting. When Crest makes a post for you, or you save a draft, it waits here until you approve it.</p> : (
            <div className="stack">
              {drafts.map((p: any) => {
                const item = library.find((m) => m.id === p.mediaId);
                const future = p.scheduledAt && Date.parse(p.scheduledAt) > Date.now() + 60_000;
                return (
                  <div key={p.id} className="card inner" style={{ gridTemplateColumns: "auto 1fr", alignItems: "start" }}>
                    <Thumb item={item} size={64} />
                    <div style={{ display: "grid", gap: 8, minWidth: 0 }}>
                      <div className="row"><span className="tag warn">Draft</span>{p.source !== "manual" && <span className="tag">{p.source === "pipeline" ? "Made by Crest" : "From Crest"}</span>}<span className="small muted">{p.channels.map((c: string) => names[c]).join(" · ")}</span></div>
                      {p.title && <b>{p.title}</b>}
                      <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{(p.texts?.[p.channels[0]] || p.text || "(no caption yet)").slice(0, 400)}</p>
                      {future && <span className="small muted">Suggested time: <b style={{ color: "var(--ink)" }}>{when(p.scheduledAt)}</b>{p.slotReason ? `. ${p.slotReason}` : ""}</span>}
                      <div className="row">
                        {future && <button className="btn sm primary" onClick={() => act(`posts/${p.id}/approve`, "POST", `Approve this and schedule it for ${when(p.scheduledAt)} on ${p.channels.map((c: string) => names[c]).join(", ")}?`, {})}>Approve for {when(p.scheduledAt)}</button>}
                        <button className={`btn sm ${future ? "" : "primary"}`} onClick={() => act(`posts/${p.id}/approve`, "POST", `Post this now to ${p.channels.map((c: string) => names[c]).join(", ")}?`, { now: true })}>Post now</button>
                        <button className="btn sm" onClick={() => open(p)}>Edit</button>
                        <button className="btn ghost sm" onClick={() => act(`posts/${p.id}`, "DELETE", "Delete this draft? The video stays in the Studio.")}>Delete</button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {listView === "calendar" && (
          <>
            <PostCalendar posts={data.posts.filter((p: any) => p.status !== "draft" || p.scheduledAt).map((p: any) => ({ ...p, text: p.title || p.texts?.[p.channels[0]] || p.text || "Untitled" }))} h24={h24} names={names} onOpen={setOpenPost} openId={openPost} />
            {picked && (
              <div className="card inner" style={{ marginTop: 12 }}>
                <div className="row"><span className={`tag ${STATUS[picked.status]?.[1] ?? ""}`}>{STATUS[picked.status]?.[0] ?? picked.status}</span><b>{when(picked.scheduledAt ?? picked.createdAt)}</b>{picked.slotReason && <span className="small muted">{picked.slotReason}</span>}</div>
                <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{picked.texts?.[picked.channels[0]] || picked.text}</p>
                <Results p={picked} /><Problems p={picked} />
                <div className="row">
                  {(picked.status === "scheduled" || picked.status === "draft") && <button className="btn sm" onClick={() => open(picked)}>Edit</button>}
                  {picked.status === "scheduled" && <button className="btn sm" onClick={() => act(`posts/${picked.id}/unschedule`, "POST", "")}>Move back to drafts</button>}
                  {["failed", "partial", "missed"].includes(picked.status) && <button className="btn sm" onClick={() => act(`posts/${picked.id}/retry`, "POST", "Try again on the platforms it did not reach? Check they did not receive it first, so it does not go out twice.")}>Retry</button>}
                  <button className="btn ghost sm" onClick={() => { setOpenPost(""); act(`posts/${picked.id}`, "DELETE", picked.status === "posted" || picked.status === "partial" ? "Remove this from Ripple? It stays up on the platforms, and Insights stops counting it." : "Delete this post?"); }}>Delete</button>
                </div>
              </div>
            )}
          </>
        )}

        {listView === "sent" && (
          sent.length === 0 ? <p className="small muted">Nothing has gone out yet.</p> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>When</th><th>Post</th><th>Where</th><th /></tr></thead>
                <tbody>
                  {sent.slice(0, 100).map((p: any) => (
                    <tr key={p.id}>
                      <td style={{ whiteSpace: "nowrap" }}>{when(Object.values(p.results ?? {}).map((r: any) => r?.at).filter(Boolean)[0] ?? p.scheduledAt ?? p.createdAt)}<br /><span className={`tag ${STATUS[p.status]?.[1] ?? ""}`}>{STATUS[p.status]?.[0] ?? p.status}</span></td>
                      <td style={{ maxWidth: 420 }}>{p.title && <b>{p.title}<br /></b>}<span style={{ overflowWrap: "anywhere" }}>{(p.texts?.[p.channels[0]] || p.text || "").slice(0, 180)}</span><Problems p={p} /></td>
                      <td><Results p={p} /></td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        {["failed", "partial", "missed"].includes(p.status) && <button className="btn sm" onClick={() => act(`posts/${p.id}/retry`, "POST", "Try again on the platforms it did not reach? Check they did not receive it first, so it does not go out twice.")}>Retry</button>}{" "}
                        <button className="btn ghost sm" onClick={() => act(`posts/${p.id}`, "DELETE", "Remove this from Ripple? Anything already posted stays up on the platforms.")}>Remove</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </section>
    </div>
  );
}
