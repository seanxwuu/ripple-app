"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, fmtDate, JobProgress, useJob, useKept } from "@/components/client";
import Thumb from "@/components/Thumb";
import { ask } from "@/components/ask";

const KINDS: [string, string, string][] = [
  ["video", "Video", "Describe the shot: who or what, doing what, where, how the camera moves, the mood."],
  ["image", "Picture", "Describe the picture."],
  ["music", "Music", "Genre, tempo and mood, e.g. warm lo-fi beat, 90 bpm, relaxed."],
  ["voice", "Voice-over", "The script to read out, word for word."],
];
const size = (bytes: number) => (bytes > 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

export default function StudioPage() {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState("");
  const load = () => api("studio").then((d) => { setData(d); return d; }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  // Making one thing.
  const [kind, setKind] = useKept("studio:kind", "video");
  const [prompt, setPrompt] = useKept("studio:prompt", "");
  const [tool, setTool] = useKept("studio:tool", "");
  const [aspect, setAspect] = useKept("studio:aspect", "9:16");
  const [seconds, setSeconds] = useKept("studio:seconds", "");
  const [refs, setRefs] = useState<string[]>([]);
  const make = useJob((job) => { load(); if (job.status === "done" && (job.result as any)?.mediaId) setOpen((job.result as any).mediaId); }, "make");

  // The whole run: idea to a drafted post.
  const [idea, setIdea] = useKept("studio:idea", "");
  const [music, setMusic] = useKept("studio:music", true);
  const [runWhen, setRunWhen] = useKept("studio:when", "draft");
  const run = useJob(() => load(), "run");

  // The library.
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState("");
  const [uploading, setUploading] = useState(false);
  const [name, setName] = useState("");
  const [audioId, setAudioId] = useState("");
  const [volume, setVolume] = useState(80);
  const [keepSound, setKeepSound] = useState(false);
  const [start, setStart] = useState("0");
  const [length, setLength] = useState("15");
  const edit = useJob((job) => { load(); if (job.status === "done" && (job.result as any)?.mediaId) setOpen((job.result as any).mediaId); }, "edit");

  if (!data) return <div className="stack"><div className="head"><h1>Studio</h1></div>{error && <div className="note bad">{error}</div>}</div>;

  const tools = data.tools.filter((t: any) => t.makes.includes(kind));
  const chosenTool = tools.find((t: any) => t.id === tool) ?? tools[0];
  const items: any[] = data.items;
  const shown = items.filter((m) => filter === "all" || m.kind === filter);
  const item = items.find((m) => m.id === open);
  const sounds = items.filter((m) => m.kind === "audio");
  const pictures = items.filter((m) => m.kind === "image");
  const ready = data.platforms.filter((p: any) => p.ready);

  const start1 = async (path: string, body: unknown, job: { watch: (id: string) => void }) => {
    setError("");
    try {
      job.watch((await api(path, { body })).jobId);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    setError("");
    for (const f of [...files].slice(0, 10)) {
      const res = await fetch(`/api/media?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
      if (!res.ok) setError((await res.json().catch(() => ({}))).error || `Upload failed (${res.status}).`);
    }
    setUploading(false);
    load();
  };
  const rename = async () => { if (item && name.trim() && name !== item.name) { await api(`media/${item.id}`, { method: "PUT", body: { name } }).catch((e) => setError(e.message)); load(); } };
  const remove = async () => {
    if (!item || !(await ask(`Delete "${item.name}" from the library? Posts that already went out are not affected.`, true))) return;
    try { await api(`media/${item.id}`, { method: "DELETE" }); setOpen(""); } catch (e) { setError((e as Error).message); }
    load();
  };

  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Studio</h1>
          <p className="sub">Make video, pictures, music and voice-overs with the AI tools you have connected, then cut, reframe and score them. Everything lands in the library below, ready to post.</p>
        </div>
      </div>
      {data.off && <div className="note info">Making things is switched off in the public demo.</div>}
      {error && <div className="note bad" role="alert">{error}</div>}

      <div className="cols cols-even">
        <section className="card">
          <div className="card-head"><h2>Make something</h2>
            <div className="seg pill" role="group" aria-label="What to make">
              {KINDS.map(([id, label]) => <button key={id} type="button" className={kind === id ? "on" : ""} aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</button>)}
            </div>
          </div>
          {tools.length === 0 ? (
            <div className="note warn">No tool that makes {kind === "image" ? "pictures" : kind === "voice" ? "voice-overs" : kind} is connected. Add one under <Link href="/connections">{kind === "music" || kind === "voice" ? "Music and voice" : "Video and images"} in Connections</Link>{kind === "video" ? " (Higgsfield, Runway, Google Veo, Sora), or upload your own videos below." : "."}</div>
          ) : (
            <div className="stack">
              <label className="field">{kind === "voice" ? "Script" : "Prompt"}
                <textarea rows={5} value={prompt} placeholder={KINDS.find((k) => k[0] === kind)?.[2]} onChange={(e) => setPrompt(e.target.value)} />
              </label>
              <div className="row" style={{ alignItems: "flex-end" }}>
                <label className="field-lite">Tool
                  <select value={chosenTool?.id ?? ""} onChange={(e) => setTool(e.target.value)}>{tools.map((t: any) => <option key={t.id} value={t.id}>{t.names?.[kind] ?? t.name}</option>)}</select>
                </label>
                {(kind === "video" || kind === "image") && (
                  <label className="field-lite">Shape
                    <select value={aspect} onChange={(e) => setAspect(e.target.value)}><option value="9:16">Tall 9:16 (Reels, Shorts, TikTok)</option><option value="16:9">Wide 16:9</option><option value="1:1">Square 1:1</option></select>
                  </label>
                )}
                {(kind === "video" || kind === "music") && (
                  <label className="field-lite">Seconds
                    <input type="number" min={3} max={300} value={seconds} placeholder={kind === "video" ? "tool's default" : "30"} onChange={(e) => setSeconds(e.target.value)} style={{ width: 120 }} />
                  </label>
                )}
              </div>
              {chosenTool?.references && (kind === "video" || kind === "image") && pictures.length > 0 && (
                <div>
                  <div className="field-lite" style={{ marginBottom: 6 }}>Start from a picture (optional)</div>
                  <div className="media-grid" style={{ maxHeight: 190, overflowY: "auto" }}>
                    {pictures.slice(0, 24).map((m) => <button key={m.id} type="button" className={`media-tile ${refs.includes(m.id) ? "on" : ""}`} aria-pressed={refs.includes(m.id)} onClick={() => setRefs(refs.includes(m.id) ? refs.filter((r) => r !== m.id) : [...refs, m.id].slice(-4))}><Thumb item={m} size={56} /><span>{m.name}</span></button>)}
                  </div>
                </div>
              )}
              <div className="row">
                <button className="btn primary" disabled={make.running || prompt.trim().length < 3 || data.off} onClick={() => start1("studio/generate", { kind, prompt, tool: chosenTool?.id, aspect, seconds: Number(seconds) || undefined, references: refs }, make)}>{make.running ? "Making…" : `Make ${kind === "image" ? "the picture" : kind === "music" ? "the track" : kind === "voice" ? "the voice-over" : "the video"}`}</button>
                <span className="small muted">Uses {chosenTool?.names?.[kind] ?? chosenTool?.name}'s credits. {kind === "video" ? "A video takes a few minutes." : ""}</span>
              </div>
              <JobProgress job={make.job} />
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-head"><h2>Idea to post, in one run</h2></div>
          <div className="stack">
            <p className="small muted" style={{ margin: 0 }}>Crest writes the shot, makes the video{data.can.music ? ", puts music under it" : ""}, writes a caption and hashtags for each platform, and leaves the post {runWhen === "best" ? "scheduled at the best time" : "as a draft for you to approve"}.</p>
            <label className="field">The idea
              <textarea rows={4} value={idea} placeholder="e.g. A barista pours our new oat cold brew in slow motion, morning light, ends on the can." onChange={(e) => setIdea(e.target.value)} />
            </label>
            <label className="switch"><input type="checkbox" checked={music && data.can.music} disabled={!data.can.music} onChange={(e) => setMusic(e.target.checked)} /><i />Add music{!data.can.music && <span className="small muted">(connect ElevenLabs or Stable Audio)</span>}</label>
            <label className="field-lite">Then
              <select value={runWhen} onChange={(e) => setRunWhen(e.target.value)} style={{ maxWidth: 360 }}>
                <option value="draft">Leave a draft for me to approve</option>
                <option value="best" disabled={!ready.length}>Schedule it for the best time</option>
              </select>
            </label>
            <p className="small muted" style={{ margin: 0 }}>{ready.length ? `Goes to ${ready.map((p: any) => p.name).join(", ")}.` : <>No platform is connected yet, so the post will be a draft. <Link href="/connections">Connect one</Link>.</>}</p>
            <div className="row">
              <button className="btn primary" disabled={run.running || idea.trim().length < 3 || !data.can.video || data.off} onClick={async () => { if (runWhen === "best" && !(await ask(`Make this video and schedule it on ${ready.map((p: any) => p.name).join(", ")} without another look?`, true))) return; start1("pipeline", { idea, music: music && data.can.music, when: runWhen, aspect: "9:16" }, run); }}>{run.running ? "Working…" : "Make it"}</button>
              {!data.can.video && <span className="small muted">Needs a video tool. <Link href="/connections">Connect one</Link>.</span>}
              {!data.hasModel && data.can.video && <span className="small muted">Without a model connected, your idea is used as the prompt and the caption as it is.</span>}
            </div>
            <JobProgress job={run.job} />
            {run.job?.status === "done" && <div className="note info">Done. <Link href="/posts">Open Posts</Link> to look at it{(run.job.result as any)?.status === "draft" ? " and approve it" : ""}.</div>}
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <div className="row"><h2>Library</h2>
            <div className="seg pill" role="group" aria-label="Which files to show">
              {[["all", "All"], ["video", "Videos"], ["image", "Pictures"], ["audio", "Sound"]].map(([id, label]) => <button key={id} type="button" className={filter === id ? "on" : ""} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}<span>{id === "all" ? items.length : items.filter((m) => m.kind === id).length}</span></button>)}
            </div>
          </div>
          <label className="btn sm" style={{ display: "inline-flex", alignItems: "center", flex: "none" }}>{uploading ? "Uploading…" : "Upload"}<input type="file" multiple accept="video/mp4,video/quicktime,video/webm,image/jpeg,image/png,image/webp,audio/mpeg,audio/wav,audio/mp4" hidden disabled={uploading} onChange={(e) => upload(e.target.files)} /></label>
        </div>
        {shown.length === 0 ? <p className="small muted">Nothing here yet. Make something above, or upload videos, pictures and sound (videos up to {Math.round(data.limits.video / 1048576)} MB).</p> : (
          <div className="lib">
            <div className="media-grid lib-grid">
              {shown.map((m) => (
                <button key={m.id} type="button" className={`media-tile ${open === m.id ? "on" : ""}`} onClick={() => { setOpen(open === m.id ? "" : m.id); setName(m.name); }}>
                  <Thumb item={m} size={96} /><span>{m.name}</span>
                </button>
              ))}
            </div>
            {item && (
              <aside className="card inner lib-detail">
                {item.kind === "video" ? <video key={item.id} src={`/api/media/${item.id}`} controls playsInline preload="metadata" className="lib-player" /> : item.kind === "image" ? <img src={`/api/media/${item.id}`} alt="" className="lib-player" /> : <audio key={item.id} src={`/api/media/${item.id}`} controls style={{ width: "100%" }} />}
                <input value={name} onChange={(e) => setName(e.target.value)} onBlur={rename} aria-label="Name" />
                <span className="small muted">{item.source === "generated" ? `Made with ${item.tool}` : item.source === "edited" ? "Edited here" : "Uploaded"} · {fmtDate(item.createdAt)} · {size(item.size)}{item.seconds ? ` · ${Math.round(item.seconds)}s` : ""}{item.width ? ` · ${item.width}×${item.height}` : ""}</span>
                {item.prompt && <p className="small" style={{ margin: 0, overflowWrap: "anywhere" }}><b>Prompt:</b> {item.prompt}</p>}
                <div className="row">
                  {item.kind !== "audio" && <Link className="btn sm primary" href={`/posts?media=${item.id}`} style={{ display: "inline-flex", alignItems: "center" }}>Post this</Link>}
                  <a className="btn sm" href={`/api/media/${item.id}`} download={item.name} style={{ display: "inline-flex", alignItems: "center" }}>Download</a>
                  <button className="btn ghost sm" onClick={remove}>Delete</button>
                </div>
                {item.kind === "video" && (
                  <>
                    <h3>Add music or a voice-over</h3>
                    {sounds.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Make a track above (Music or Voice-over), or upload a sound file, and it can go under this video.</p> : (
                      <>
                        <div className="row" style={{ alignItems: "flex-end" }}>
                          <label className="field-lite" style={{ flex: 1, minWidth: 140 }}>Track<select value={audioId || sounds[0].id} onChange={(e) => setAudioId(e.target.value)}>{sounds.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
                          <label className="field-lite">Volume {volume}%<input type="range" min={10} max={150} step={5} value={volume} onChange={(e) => setVolume(Number(e.target.value))} /></label>
                        </div>
                        <div className="row">
                          <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={keepSound} onChange={(e) => setKeepSound(e.target.checked)} />Keep the video's own sound</label>
                          <button className="btn sm" disabled={edit.running} onClick={() => start1("studio/edit", { action: "add-audio", videoId: item.id, audioId: audioId || sounds[0].id, volume, keepSound }, edit)}>Add it</button>
                        </div>
                      </>
                    )}
                    <h3>Cut and reframe</h3>
                    <div className="row" style={{ alignItems: "flex-end" }}>
                      <label className="field-lite">From second<input type="number" min={0} value={start} onChange={(e) => setStart(e.target.value)} style={{ width: 90 }} /></label>
                      <label className="field-lite">For seconds<input type="number" min={1} value={length} onChange={(e) => setLength(e.target.value)} style={{ width: 90 }} /></label>
                      <button className="btn sm" disabled={edit.running} onClick={() => start1("studio/edit", { action: "clip", videoId: item.id, start: Number(start) || 0, seconds: Number(length) || 0 }, edit)}>Cut clip</button>
                      {item.width && item.height && item.width / item.height > 0.6 && <button className="btn sm" disabled={edit.running} onClick={() => start1("studio/edit", { action: "vertical", videoId: item.id }, edit)}>Make it 9:16</button>}
                    </div>
                    <JobProgress job={edit.job} />
                  </>
                )}
              </aside>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
