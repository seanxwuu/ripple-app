"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, fmtDate } from "@/components/client";
import CrestChat from "@/components/CrestChat";
import GettingStarted from "@/components/GettingStarted";

const short = (text: string, n = 70) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);

export default function AssistantPage() {
  const [data, setData] = useState<any>(null);
  const [slot, setSlot] = useState<any>(null);
  const [waiting, setWaiting] = useState<any>(null);
  const load = () => {
    api("posts").then((d) => {
      setData(d);
      const ready = d.channels.filter((c: any) => c.ready).map((c: any) => c.id);
      if (ready.length) api(`posts/slot?channels=${ready.join(",")}`).then(setSlot).catch(() => {});
    }).catch(() => {});
    api("notifications").then(setWaiting).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const posts: any[] = data?.posts ?? [];
  const next = posts.filter((p) => p.status === "scheduled" && p.scheduledAt).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt)).slice(0, 4);
  const drafts = posts.filter((p) => p.status === "draft");
  const failed = posts.filter((p) => p.status === "failed" || p.status === "partial" || p.status === "missed");
  const channels: any[] = data?.channels ?? [];

  return (
    <>
      <GettingStarted />
      <CrestChat
        onActions={load}
        side={
          <aside className="crest-side">
            <section className="card fill">
              <div className="card-head"><h2>What is lined up</h2><Link className="btn sm" href="/posts">Posts</Link></div>
              <div className="stack">
                <div>
                  <p className="small muted">Platforms</p>
                  <div className="row" style={{ flexWrap: "wrap", marginTop: 4 }}>
                    {channels.map((c) => <span key={c.id} className={`tag ${c.ready ? "good" : ""}`} title={c.ready ? c.account || "connected" : c.todo}>{c.name}</span>)}
                  </div>
                  {data && !channels.some((c) => c.ready) && <p className="small muted" style={{ marginTop: 6 }}>Nothing is connected yet. <Link href="/connections">Connect a platform</Link> so posts can go out.</p>}
                </div>

                <div>
                  <p className="small muted">Going out next</p>
                  {next.length === 0 && <p className="small" style={{ marginTop: 4 }}>Nothing is scheduled.</p>}
                  {next.map((p) => (
                    <p key={p.id} className="small" style={{ marginTop: 6 }}>
                      <b>{fmtDate(p.scheduledAt)}</b> · {p.channels.map((c: string) => channels.find((x) => x.id === c)?.name ?? c).join(", ")}<br />
                      <span className="muted">{short(p.title || p.text || "Video only")}</span>
                    </p>
                  ))}
                </div>

                <div className="row" style={{ flexWrap: "wrap" }}>
                  <Link className="tag" href="/posts">{drafts.length} {drafts.length === 1 ? "draft" : "drafts"} to approve</Link>
                  <Link className="tag" href="/replies">{waiting?.replies ?? 0} {waiting?.replies === 1 ? "reply" : "replies"} waiting</Link>
                  {failed.length > 0 && <Link className="tag bad" href="/posts">{failed.length} did not go out</Link>}
                </div>

                {slot && (
                  <div>
                    <p className="small muted">Best time to post next</p>
                    <p className="small" style={{ marginTop: 4 }}><b>{fmtDate(slot.at)}</b></p>
                    <p className="small muted">{slot.reason}</p>
                  </div>
                )}
                <p className="small muted" style={{ marginTop: "auto" }}>Ask Crest for a video, a week of posts or what worked last month. It asks before anything is posted or scheduled.</p>
              </div>
            </section>
          </aside>
        }
      />
    </>
  );
}
