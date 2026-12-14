"use client";

import { useEffect, useState } from "react";
import { api, fmtStamp, use24h } from "@/components/client";

// For whoever runs the server: backups, disk, what is running, what failed to
// send and which connections have stopped working, across every workspace.

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(Math.round(bytes / 1e3), 1)} KB`);
const KIND: Record<string, string> = { media: "Making a video, picture or track", edit: "Editing a video", pipeline: "Idea to post" };

export default function HealthPage() {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [bucket, setBucket] = useState<string | null>(null);
  const [h24] = use24h();
  const load = () => api("auth/health").then((d) => { setData(d); setBucket((b) => b ?? d.backup.bucket ?? ""); }).catch((e) => setError(e.message));
  useEffect(() => { load(); const t = setInterval(load, 20_000); return () => clearInterval(t); }, []);
  const act = async (key: string, fn: () => Promise<string | void>) => { setBusy(key); setNote(null); try { const text = await fn(); if (text) setNote({ text }); await load(); } catch (e) { setNote({ text: (e as Error).message, bad: true }); } setBusy(""); };

  if (error) return <div className="stack"><div className="head"><h1>Health</h1></div><div className="note bad">{error}</div></div>;
  if (!data) return <div className="stack"><div className="head"><h1>Health</h1></div></div>;
  const b = data.backup;
  const used = data.disk ? 1 - data.disk.free / data.disk.total : 0;
  const problems = [data.memory?.state === "tight" ? "memory" : "", b.overdue || b.error ? "backups" : "", used > 0.85 ? "disk space" : "", data.broken.length ? "connections" : "", data.failedTotal ? "failed posts" : ""].filter(Boolean);

  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Health</h1>
          <p className="sub">How the server itself is doing, across every workspace. Only admins see this page.</p>
        </div>
        <span className={`tag ${problems.length ? "warn" : "good"}`}>{problems.length ? `Needs a look: ${problems.join(", ")}` : "All clear"}</span>
      </div>

      <section className="card">
        <div className="card-head">
          <div><h2>Backups</h2><span className="small muted">A full copy of the database is made once a day, checked that it reads back, and the newest {b.keep} are kept on the server.</span></div>
          <div className="row" style={{ flex: "none" }}>
            <span className={`tag ${b.error || b.overdue ? "bad" : "good"}`}>{b.error ? "Last backup failed" : b.overdue ? (b.lastAt ? "Overdue" : "None yet") : "Up to date"}</span>
            <button className="btn sm primary" disabled={busy === "backup"} onClick={() => act("backup", async () => { const out = await api("auth/backup", { method: "POST" }); return out.error ? `The backup failed: ${out.error}` : `Backed up${out.offsite ? (out.offsite.ok ? ` and copied to ${out.offsite.bucket}` : `, but the copy to ${out.offsite.bucket} failed`) : ""}.`; })}>{busy === "backup" ? "Backing up…" : "Back up now"}</button>
          </div>
        </div>
        <dl className="facts">
          <div><dt>Last backup</dt><dd>{b.lastAt ? `${fmtStamp(b.lastAt, h24)} · ${size(b.bytes ?? 0)} · ${(b.documents ?? 0).toLocaleString()} documents${b.verified ? " · read back and checked" : ""}` : "None yet. The first one is made within a couple of minutes of the server starting."}{b.error && <span className="fact-line" style={{ color: "var(--bad)" }}>{b.error}</span>}</dd></div>
          <div><dt>Copy off this server</dt><dd>
            {b.offsite ? (b.offsite.ok ? `Copied to the bucket ${b.offsite.bucket} at ${fmtStamp(b.offsite.at, h24)}${b.offsite.mediaFiles ? `, with ${b.offsite.mediaFiles} new upload${b.offsite.mediaFiles === 1 ? "" : "s"}` : ""}.` : <span style={{ color: "var(--bad)" }}>The copy to {b.offsite.bucket} failed: {b.offsite.error}</span>) : b.bucket ? "A bucket is set. The next backup is copied to it." : <span style={{ color: "var(--warn)" }}>Not set up. The backups sit on the same disk as the database, so losing the disk loses both.</span>}
          </dd></div>
        </dl>
        <form className="row" style={{ alignItems: "flex-end", marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); act("bucket", async () => { await api("auth/backup", { method: "PUT", body: { bucket } }); return bucket ? "Saved. Press Back up now to test the copy." : "Copying off this server is switched off."; }); }}>
          <label className="field grow" style={{ maxWidth: 380 }}>Google Cloud Storage bucket for copies<input type="text" value={bucket ?? ""} onChange={(e) => setBucket(e.target.value)} placeholder="my-ripple-backups" disabled={b.bucketFromEnvironment} /></label>
          <button className="btn" disabled={busy === "bucket" || b.bucketFromEnvironment}>Save</button>
          {b.backups[0] && <a className="btn" href={`/api/auth/backup-file?file=${encodeURIComponent(b.backups[0].file)}`}>Download the latest backup</a>}
        </form>
        {note && <p className="small" style={{ marginTop: 8, color: note.bad ? "var(--bad)" : "var(--accent-text)" }}>{note.text}</p>}
        <details className="small muted" style={{ marginTop: 10 }}>
          <summary>How to set up the bucket, and how to restore</summary>
          <p style={{ marginTop: 6 }}><b>Bucket.</b> In the Google Cloud console create a Cloud Storage bucket, then give this VM's service account the "Storage Object Admin" role on it, and make sure the VM's access scope for Storage is "Read Write" (VM details → Edit → Access scopes; the VM has to be stopped to change it). The server signs in as itself, so no key is stored here. Uploaded pictures and videos are copied too.</p>
          <p style={{ marginTop: 6 }}><b>Restore.</b> On the server run <span className="mono">sudo bash ~/Ripple/deploy/restore.sh</span> to list the backups, then <span className="mono">sudo bash ~/Ripple/deploy/restore.sh latest</span> (or a file name, or a <span className="mono">gs://</span> address in the bucket). The backup is checked first and the current database is set aside, so a restore can be undone.</p>
          <p style={{ marginTop: 6 }}><b>Keep deploy/.env safe.</b> Saved API keys inside a backup are encrypted with the HUB_SECRET in that file. A backup restored without it has every post and video, but none of the saved keys.</p>
        </details>
      </section>

      {data.memory && (() => {
        const m = data.memory, share = Math.min(m.peak / m.limit, 1), now = Math.min(m.used / m.limit, 1);
        return (
          <section className="card">
            <div className="card-head"><h2>Memory</h2><span className={`tag ${m.state === "tight" ? "bad" : m.state === "close" ? "warn" : "good"}`}>{m.state === "tight" ? "Tight: time for a bigger server" : m.state === "close" ? "Getting close" : "Plenty of room"}</span></div>
            <div className="bar" style={{ marginBottom: 6 }} title="Right now"><i style={{ width: `${Math.round(now * 100)}%`, background: now > 0.85 ? "var(--bad)" : undefined }} /></div>
            <p className="small muted" style={{ marginBottom: 12 }}>
              Using {size(m.used)} of the {size(m.limit)} the app may use right now. The most it has needed since it started is <b>{size(m.peak)}</b> ({Math.round(share * 100)}%).{" "}
              {m.state === "tight" ? "That is close enough to the ceiling that big runs will slow everything down or restart the app. Move the server to a machine with more memory, then run the update script: the app takes the extra room by itself." : m.state === "close" ? (share > 0.6 ? "There is room for everyday use, but a very large list or a big batch of documents could reach the ceiling. A machine with more memory would give headroom." : `The app itself has room, but the server as a whole has only ${size(m.available)} left, so things may feel slow. Something else on the server is using the memory, or the machine is simply small.`) : "Nothing to do."}
              {m.swap > 64e6 && m.state === "fine" ? ` The server has moved ${size(m.swap)} of the app's idle memory onto disk, which is normal on a small machine and nothing to act on.` : ""}
            </p>
            <dl className="facts">
              <div><dt>Server memory</dt><dd>{size(m.machine)}{m.available !== undefined ? ` · ${size(m.available)} available` : ""}</dd></div>
              <div><dt>Processors</dt><dd>{m.cores} · load {m.load.toFixed(2)}</dd></div>
              {data.heaviest?.map((h: any, i: number) => <div key={i}><dt>{h.what}</dt><dd>{size(h.bytes)}</dd></div>)}
            </dl>
            {data.heaviest?.length > 0 && <p className="small muted" style={{ marginTop: 8 }}>The largest things stored. Each is loaded whole when it is used, and needs about five times its size in memory while it is being worked on.</p>}
          </section>
        );
      })()}

      <div className="cols cols-even">
        <section className="card">
          <div className="card-head"><h2>Disk and server</h2>{data.disk && <span className={`tag ${used > 0.85 ? "bad" : used > 0.7 ? "warn" : "good"}`}>{Math.round(used * 100)}% of the disk used</span>}</div>
          {data.disk && <div className="bar" style={{ marginBottom: 12 }}><i style={{ width: `${Math.round(used * 100)}%`, background: used > 0.85 ? "var(--bad)" : undefined }} /></div>}
          <dl className="facts">
            {data.disk && <div><dt>Free space</dt><dd>{size(data.disk.free)} of {size(data.disk.total)}</dd></div>}
            <div><dt>Database</dt><dd>{size(data.storage.database)}</dd></div>
            <div><dt>Uploads</dt><dd>{size(data.storage.uploads)}</dd></div>
            <div><dt>Backups on this server</dt><dd>{size(data.storage.backups)}</dd></div>
            <div><dt>Memory in use</dt><dd>{size(data.server.memory)}</dd></div>
            <div><dt>Running since</dt><dd>{fmtStamp(data.server.upSince, h24)}</dd></div>
            <div><dt>Workspaces</dt><dd>{data.server.workspaces}</dd></div>
          </dl>
        </section>
        <section className="card">
          <div className="card-head"><h2>Runs in progress</h2><span className="tag">{data.runs.length} running</span></div>
          {data.runs.length === 0 ? <p className="muted">Nothing is running right now.</p> : (
            <div className="stack" style={{ gap: 10 }}>
              {data.runs.map((r: any) => (
                <div key={r.id}>
                  <div className="row small" style={{ justifyContent: "space-between" }}><span><b>{KIND[r.kind] ?? r.kind}</b> · {r.workspace}</span><span className="muted">{r.stage}{r.total ? ` · ${r.done} of ${r.total}` : ""}</span></div>
                  <div className="bar"><i style={{ width: `${r.total ? Math.round((r.done / r.total) * 100) : 5}%` }} /></div>
                </div>
              ))}
            </div>
          )}
          <p className="small muted" style={{ marginTop: 10 }}>Runs carry on by themselves after an update or a restart.</p>
        </section>
      </div>

      <section className="card">
        <div className="card-head"><div><h2>Connections that stopped working</h2><span className="small muted">A connected tool whose last use failed: an expired key, a plan that ran out, a service that is down. It clears the next time the tool answers.</span></div><span className={`tag ${data.broken.length ? "bad" : "good"}`}>{data.broken.length ? `${data.broken.length} failing` : "All answering"}</span></div>
        {data.broken.length > 0 && (
          <div className="table-wrap"><table>
            <thead><tr><th>Workspace</th><th>Tool</th><th>What it said</th><th>Last failed</th></tr></thead>
            <tbody>{data.broken.map((c: any, i: number) => <tr key={i}><td>{c.workspace}</td><td><b>{c.tool}</b>{c.fails > 1 && <div className="small muted">{c.fails} times in a row</div>}</td><td className="small" style={{ overflowWrap: "anywhere" }}>{c.message}</td><td style={{ whiteSpace: "nowrap" }}>{fmtStamp(c.at, h24)}</td></tr>)}</tbody>
          </table></div>
        )}
      </section>

      <section className="card">
        <div className="card-head"><div><h2>Failed posts</h2><span className="small muted">Posts a platform refused in the last two weeks.</span></div><span className={`tag ${data.failedTotal ? "warn" : "good"}`}>{data.failedTotal ? `${data.failedTotal} failed` : "None"}</span></div>
        {data.failed.length > 0 && (
          <div className="table-wrap"><table>
            <thead><tr><th>Workspace</th><th>Platform</th><th>Post</th><th>Why</th><th>When</th></tr></thead>
            <tbody>{data.failed.map((f: any, i: number) => <tr key={i}><td>{f.workspace}</td><td>{f.bucket}</td><td>{f.person}</td><td className="small" style={{ overflowWrap: "anywhere" }}>{f.note}</td><td style={{ whiteSpace: "nowrap" }}>{fmtStamp(f.at, h24)}</td></tr>)}</tbody>
          </table></div>
        )}
      </section>

      <section className="card">
        <div className="card-head"><div><h2>Usage this month</h2><span className="small muted">Calls each workspace made on its own connected tools. Counts, not prices.</span></div></div>
        {data.usage.length === 0 ? <p className="muted">Nothing used yet this month.</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Workspace</th><th style={{ textAlign: "right" }}>Model calls</th><th style={{ textAlign: "right" }}>Videos, pictures and audio made</th><th style={{ textAlign: "right" }}>Pages read</th><th style={{ textAlign: "right" }}>Posts and replies sent</th></tr></thead>
            <tbody>{data.usage.map((u: any) => <tr key={u.workspace}><td>{u.workspace}</td>{[u.model, u.media, u.scrapes, u.sends].map((v: number, i: number) => <td key={i} style={{ textAlign: "right" }}>{v.toLocaleString()}</td>)}</tr>)}</tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}
