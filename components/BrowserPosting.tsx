"use client";

import { useEffect, useState } from "react";
import { api, fmtDate } from "./client";
import { ask } from "./ask";

// Posting to TikTok and YouTube through the person's own browser, with the
// Ripple Poster extension, instead of through those platforms' APIs.
export default function BrowserPosting() {
  const [data, setData] = useState<any>(null);
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);
  const load = () => api("browser-posting").then(setData).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 20_000); return () => clearInterval(t); }, []);
  if (!data) return null;
  const locked = !data.canManage;
  const save = async (patch: Record<string, unknown>) => {
    setNote("");
    try { await api("browser-posting", { method: "PUT", body: patch }); await load(); } catch (e) { setNote((e as Error).message); }
  };
  const code = data.key ? `${data.site}#${data.key}` : "";
  const on = Object.values(data.channels).some(Boolean);
  const alive = data.seenAt && Date.now() - Date.parse(data.seenAt) < 3 * 60_000;
  const newCode = async () => {
    if (!(await ask("Make a new pairing code? The extension stops working until you paste the new one into it."))) return;
    try { await api("browser-posting", { method: "POST" }); await load(); } catch (e) { setNote((e as Error).message); }
  };

  return (
    <section className="card wide" style={{ gridColumn: "1 / -1" }}>
      <div className="card-head" style={{ alignItems: "flex-start" }}>
        <div>
          <h2>Post through my browser {on && <span className={`tag ${alive ? "good" : "warn"}`} style={{ marginLeft: 6 }}>{alive ? "extension connected" : data.seenAt ? `extension last seen ${fmtDate(data.seenAt)}` : "extension not paired yet"}</span>}</h2>
          <p className="small muted" style={{ marginTop: 3 }}>Posting through a platform's API needs an app there: TikTok and YouTube keep posts private until theirs is audited, X charges per post, and Meta needs an app and tokens. With a platform switched on here, Ripple hands the post to the Ripple extension instead, which posts it on the platform's own page in your signed-in browser. A platform switched on here needs no connection above to post.</p>
        </div>
        <a className="btn sm" href="/ripple-poster.zip" download>Download the extension</a>
      </div>
      <div className="stack">
        <div className="row" style={{ flexWrap: "wrap", gap: 18 }}>
          {([["tiktok", "TikTok"], ["instagram", "Instagram"], ["youtube", "YouTube"], ["facebook", "Facebook"], ["x", "X"]] as const).map(([id, name]) => (
            <label className="switch" key={id}><input type="checkbox" disabled={locked} checked={Boolean(data.channels[id])} onChange={(e) => save({ channels: { [id]: e.target.checked } })} /><i /><span>{name}</span></label>
          ))}
          <label className="switch"><input type="checkbox" disabled={locked} checked={data.auto} onChange={(e) => save({ auto: e.target.checked })} /><i /><span>Press Post for me</span></label>
        </div>
        {!data.auto && <p className="small muted">With "Press Post for me" off, the extension fills everything in and stops, so you look it over and press Post yourself.</p>}
        {code && data.canManage && (
          <div>
            <p className="small muted">Pairing code</p>
            <div className="row" style={{ marginTop: 4 }}>
              <input type="password" readOnly value={code} aria-label="Pairing code" onFocus={(e) => e.target.select()} />
              <button className="btn sm" onClick={async () => { await navigator.clipboard?.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>{copied ? "Copied" : "Copy"}</button>
              <button className="btn ghost sm" onClick={newCode}>New code</button>
            </div>
            <p className="small muted" style={{ marginTop: 4 }}>Treat it like a password: whoever has it can fetch the videos waiting to be posted.</p>
          </div>
        )}
        <details className="small muted">
          <summary>How to set it up</summary>
          <ol style={{ margin: "8px 0 0 18px", display: "grid", gap: 4 }}>
            <li>Download the extension and unzip it.</li>
            <li>In Chrome, open <span className="mono">chrome://extensions</span>, switch on Developer mode, press <b>Load unpacked</b> and choose the unzipped folder.</li>
            <li>Switch on the platforms above, copy the pairing code, click the Ripple icon in Chrome (pin it from the puzzle-piece menu) and paste the code in. Ripple opens beside the page, with Crest on its second tab.</li>
            <li>In that same browser, sign in to each platform you switched on, with the account you post as. For a Facebook Page, switch into the Page on Facebook first: the reel goes out as whichever profile is active there.</li>
            <li>Post or schedule from Ripple as usual. Within a minute a tab opens, the video uploads and the tab closes. The browser has to be open at the time, so a post scheduled for when the computer is asleep goes out when it wakes (up to a day later).</li>
          </ol>
        </details>
        <p className="small muted">This is not how these platforms mean posting to be automated, so an account could be limited for it. Insights numbers and replies still need the platform's connection above; without it, posts go out but Ripple can't read how they did or answer comments. X takes words alone, a picture or a video this way; the others take videos.</p>
        {data.waiting > 0 && <p className="small">{data.waiting} {data.waiting === 1 ? "post is" : "posts are"} waiting for the browser.</p>}
        {note && <div className="note bad">{note}</div>}
      </div>
    </section>
  );
}
