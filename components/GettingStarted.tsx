"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/components/client";

// The first-run guide: what Ripple does, in the order it does it, with each
// step ticked off as the workspace gets there. It reads what is actually in
// the workspace, so it is never out of step with it. It can be hidden, and
// brought back from Settings.

type Step = { id: string; title: string; how: string; href: string; go: string; optional?: boolean };
const STEPS: Step[] = [
  { id: "model", title: "Connect a model", how: "The model is Crest's brain: it writes the shots, the captions, the hashtags and the replies, and reads your numbers. Paste a key from Anthropic, OpenAI or Google under Brain.", href: "/connections", go: "Open Connections" },
  { id: "brand", title: "Describe the brand", how: "Say what the channel is about, who watches and how it should sound, then give each platform its handle and standing hashtags. Everything Crest writes starts from this.", href: "/profiles", go: "Open Profiles" },
  { id: "platform", title: "Connect a platform", how: "TikTok, Instagram and Facebook, YouTube, X. Each card says exactly which keys it needs and where to find them. One is enough to start.", href: "/connections", go: "Open Connections" },
  { id: "tool", title: "Connect a video tool", how: "Higgsfield, Runway, Google Veo, Sora or another. Add a music tool (ElevenLabs, Stable Audio) to put a track under what you make. You can also just upload your own videos.", href: "/connections", go: "Open Connections" },
  { id: "video", title: "Make a video", how: "In the Studio, describe a shot and pick a tool, or upload one. Add music, cut a clip, reframe to 9:16.", href: "/studio", go: "Open Studio" },
  { id: "post", title: "Post it everywhere", how: "One video, a caption written for each platform, sent to all of them at once: now, or at the best time. Or tell Crest the idea and it does the whole run, leaving a draft for you to approve.", href: "/posts", go: "Open Posts" },
  { id: "replies", title: "Let Crest answer comments", how: "Replies drafts an answer to every comment. When you trust the drafts, switch a platform to send on its own, inside the hours you choose.", href: "/replies", go: "Open Replies", optional: true },
];

export default function GettingStarted() {
  const [data, setData] = useState<any>(null);
  const [open, setOpen] = useState("");
  const load = () => api("onboarding").then(setData).catch(() => {});
  useEffect(() => { load(); const onFocus = () => load(); window.addEventListener("focus", onFocus); return () => window.removeEventListener("focus", onFocus); }, []);
  if (!data || data.hidden) return null;
  const done = (s: Step) => Boolean(data.steps[s.id]);
  const required = STEPS.filter((s) => !s.optional);
  const count = required.filter(done).length;
  if (count === required.length && data.steps.replies) return null;
  const next = STEPS.find((s) => !done(s));
  const showing = STEPS.find((s) => s.id === open) ?? next ?? STEPS[0];
  const hide = async () => { setData({ ...data, hidden: true }); await api("onboarding", { method: "PUT", body: { hidden: true } }).catch(() => {}); };

  return (
    <section className="card start" aria-label="Getting started">
      <div className="card-head">
        <div>
          <h2>Getting started</h2>
          <span className="small muted">{data.trial ? "This workspace is yours alone. " : ""}Ripple makes short videos with your AI tools, posts them to every platform at once, learns what works and answers the comments. {count} of {required.length} steps done.</span>
        </div>
        <button className="btn ghost sm" onClick={hide} title="You can bring this back from Settings">Hide</button>
      </div>
      <div className="start-steps" role="tablist" aria-label="Steps">
        {STEPS.map((s, i) => (
          <button key={s.id} role="tab" aria-selected={showing.id === s.id} className={`start-step ${done(s) ? "done" : ""} ${showing.id === s.id ? "on" : ""}`} onClick={() => setOpen(s.id)}>
            <span className="start-mark" aria-hidden>{done(s) ? "✓" : i + 1}</span>
            <span>{s.title}{s.optional && <small> · optional</small>}</span>
          </button>
        ))}
      </div>
      <div className="start-detail" role="tabpanel">
        <p>{showing.how}</p>
        <div className="row" style={{ flex: "none" }}>
          {done(showing) && <span className="tag good">Done</span>}
          {showing.href === "/" ? <span className="small muted">{showing.go}</span> : <Link className={`btn sm ${done(showing) ? "" : "primary"}`} href={showing.href}>{showing.go}</Link>}
        </div>
      </div>
    </section>
  );
}
