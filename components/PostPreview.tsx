"use client";

import { useState } from "react";

// A look at the post as each platform would show it, before it goes out. These
// are plain likenesses, not the platforms' own designs: they follow each one's
// layout rules (where the caption is cut, what sits over the video) so problems
// are visible while there is still time to fix them.

export type PreviewMedia = { id: string; kind: "image" | "video" } | null;
type View = { id: string; label: string; shape: "feed" | "tall"; cut: number; limit: number };

export const PREVIEW_VIEWS: View[] = [
  { id: "tiktok", label: "TikTok", shape: "tall", cut: 90, limit: 2200 },
  { id: "instagram", label: "Instagram Reels", shape: "tall", cut: 80, limit: 2200 },
  { id: "youtube", label: "YouTube Shorts", shape: "tall", cut: 0, limit: 5000 },
  { id: "facebook", label: "Facebook", shape: "feed", cut: 480, limit: 5000 },
  { id: "x", label: "X", shape: "feed", cut: 0, limit: 280 },
];

const chars = (text: string) => [...text.replace(/https?:\/\/\S+/g, "x".repeat(23))].length;

function Media({ media, className }: { media: PreviewMedia; className: string }) {
  if (!media) return null;
  return media.kind === "image"
    ? <img className={className} src={`/api/media/${media.id}`} alt="" />
    : <video className={className} src={`/api/media/${media.id}`} muted playsInline loop controls preload="metadata" />;
}

/** Text as the platform shows it: cut at its "more" point until opened, with anything past the limit marked. */
function Body({ text, cut, limit, more = "more" }: { text: string; cut: number; limit?: number; more?: string }) {
  const [open, setOpen] = useState(false);
  const all = [...text];
  if (cut && !open && all.length > cut) return <p className="pv-text">{all.slice(0, cut).join("").trimEnd()}… <button type="button" className="pv-more" onClick={() => setOpen(true)}>{more}</button></p>;
  const kept = limit && all.length > limit ? all.slice(0, limit).join("") : text;
  const over = limit && all.length > limit ? all.slice(limit).join("") : "";
  return <p className="pv-text">{kept}{over && <mark className="pv-over" title="Past the limit: this part would be cut or the post refused">{over}</mark>}</p>;
}

export default function PostPreview({ view, text, title, media, account }: { view: string; text: string; title?: string; media: PreviewMedia; account: string }) {
  const v = PREVIEW_VIEWS.find((x) => x.id === view) ?? PREVIEW_VIEWS[0];
  const name = account || "Your brand";
  const handle = name.replace(/^@/, "").toLowerCase().replace(/[^a-z0-9._]+/g, "") || "yourbrand";
  const initial = name.replace(/^@/, "").trim().charAt(0).toUpperCase() || "Y";
  const body = text.trim();
  const empty = !body && !media;
  const Avatar = <span className="pv-avatar" aria-hidden>{initial}</span>;

  // What to watch for on this platform, worked out from the draft itself.
  const notes: { text: string; bad?: boolean }[] = [];
  if (chars(body) > v.limit) notes.push({ text: `${chars(body) - v.limit} characters over ${v.label}'s limit of ${v.limit.toLocaleString()}.`, bad: true });
  if (v.cut && [...body].length > v.cut) notes.push({ text: `Only the first ${v.cut} characters show before "${v.id === "facebook" ? "See more" : "more"}". Put the hook there.` });
  if (v.shape === "tall" && media?.kind !== "video") notes.push({ text: v.id === "instagram" && media ? "A picture goes to the Instagram feed, not Reels." : `${v.label} needs a video.`, bad: v.id !== "instagram" || !media });
  if (v.id === "instagram" && /https?:\/\//.test(body)) notes.push({ text: "Links in an Instagram caption can't be tapped. Point people to the link in your bio." });
  if (v.id === "youtube" && !title?.trim()) notes.push({ text: "No title yet: the first line of the caption will be used." });
  if (v.id === "youtube") notes.push({ text: "A tall video of three minutes or less is shown as a Short." });
  if (v.id === "x" && /https?:\/\//.test(body)) notes.push({ text: "X counts any link as 23 characters." });

  return (
    <div className="pv">
      {empty ? (
        <p className="pv-empty">Pick a video and write a caption, or let Crest write one. The post shows here as you go.</p>
      ) : v.shape === "tall" ? (
        <div className={`pv-tall pv-${v.id}`} data-no-translate>
          {media ? <Media media={media} className="pv-tall-media" /> : <div className="pv-tall-blank">No video attached</div>}
          <div className="pv-rail" aria-hidden><span>♥</span><span>💬</span><span>↗</span></div>
          <div className="pv-caption">
            <div className="pv-who" style={{ marginBottom: 6 }}>{Avatar}<b>@{handle}</b></div>
            {v.id === "youtube" && <p className="pv-text" style={{ fontWeight: 650 }}>{(title?.trim() || body.split("\n")[0]).slice(0, 100)}</p>}
            {v.id !== "youtube" && <Body text={body} cut={v.cut} limit={v.limit} />}
          </div>
        </div>
      ) : (
        <article className="pv-card" data-no-translate>
          <div className="pv-who">
            {Avatar}
            <div><b>{name.replace(/^@/, "")}</b>{v.id === "x" ? <span> @{handle} · now</span> : <span className="pv-sub">Just now · Public</span>}</div>
          </div>
          <Body text={body} cut={v.cut} limit={v.limit} more="See more" />
          <Media media={media} className="pv-media" />
          <div className="pv-actions">{(v.id === "facebook" ? ["Like", "Comment", "Share"] : ["Reply", "Repost", "Like", "Share"]).map((a) => <span key={a}>{a}</span>)}</div>
        </article>
      )}
      {v.id === "youtube" && !empty && body && <div className="preview-words"><b className="small">Description</b><Body text={body} cut={0} limit={v.limit} /></div>}
      {notes.length > 0 && <ul className="pv-notes">{notes.map((n) => <li key={n.text} className={n.bad ? "bad" : ""}>{n.text}</li>)}</ul>}
    </div>
  );
}
