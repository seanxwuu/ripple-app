"use client";

import { useEffect, useState } from "react";
import CrestSources from "@/components/CrestSources";
import BrowserPosting from "@/components/BrowserPosting";
import { api, fmtDate } from "@/components/client";
import { ask } from "@/components/ask";

const GROUP_NOTES: Record<string, string> = {
  "Brain (LLM)": "The model behind Crest, captions, hashtags, replies and what Insights learns. Connect one or more with your own key and pick which one runs.",
  Platforms: "Where posts go out, and where the numbers and comments come back from. One connection per platform; Instagram and Facebook share the Meta one.",
  "Video and images": "The generators the Studio and Crest make videos and pictures with. Each one bills your own account with that tool.",
  "Music and voice": "Soundtracks and voice-overs, which the Studio can lay under a video.",
  "Team chat": "Where notifications go, and where the team can ask Crest questions.",
};

function ConnectorCard({ c, locked, brain, reload, startOpen, onClose, redirects }: { c: any; locked: boolean; brain: string | null; reload: () => void; startOpen?: boolean; onClose?: () => void; redirects?: Record<string, string> }) {
  const [open, setOpen] = useState(Boolean(startOpen));
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const isBrain = Boolean(c.brain);
  const viaEnv = c.connected && c.fields.every((f: any) => f.source !== "saved");

  const act = async (kind: string, fn: () => Promise<any>) => {
    setBusy(kind);
    setResult(null);
    try {
      const out = await fn();
      if (out?.message) setResult(out);
      reload();
    } catch (e) {
      setResult({ ok: false, message: (e as Error).message });
    } finally {
      setBusy("");
    }
  };
  const save = () => act("save", async () => { await api(`connections/${c.id}`, { method: "PUT", body: { values } }); setValues({}); });
  const test = () => act("test", () => api(`connections/${c.id}/test`, { method: "POST" }));
  const remove = async () => (await ask(`Disconnect ${c.label}? Its saved keys are deleted.`)) && act("remove", async () => { await api(`connections/${c.id}`, { method: "DELETE" }); onClose?.(); });
  const makeBrain = () => act("brain", () => api("brain", { method: "PUT", body: { id: c.id } }));

  return (
    <div className={`connector ${c.paused ? "paused" : ""}`}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div className="grow">
          <div className="row">
            <b>{c.label}</b>
            {!c.built && <span className="tag">{c.via ? "no connection needed" : "no native connector yet"}</span>}
            {c.built && (c.paused && c.connected ? <span className="tag warn">paused · not in use</span> : <span className={`tag ${c.connected ? "good" : ""}`}>{c.connected ? (viaEnv ? "connected · environment" : "connected") : "not connected"}</span>)}
            {isBrain && brain === c.id && <span className="tag good">active brain</span>}
          </div>
          {c.authorization?.authorized && <p className="small" style={{ marginTop: 3 }}>Signed in as <b>{c.authorization.as || "your account"}</b>{c.authorization.expiresAt && <> until {fmtDate(c.authorization.expiresAt)}{Date.parse(c.authorization.expiresAt) < Date.now() && <span className="tag bad" style={{ marginLeft: 6 }}>expired</span>}</>}</p>}
          {c.authorization && !c.authorization.authorized && c.authorization.ready && <p className="small" style={{ marginTop: 3 }}><span className="tag warn">app keys saved · not signed in yet</span></p>}
          <p className="small muted" style={{ marginTop: 3 }}>{c.use}{!c.built && (c.via ? ` ${c.via}` : " Until it has one, connect it through the Other option in this group.")}</p>
        </div>
        {c.built && (
          <div className="row">
            {isBrain && c.connected && !c.paused && brain !== c.id && <button className="btn sm" onClick={makeBrain} disabled={Boolean(busy) || locked}>Use as brain</button>}
            {(c.connected || c.paused) && <button className="btn sm" title={c.paused ? "Start using this connection again" : "Keep the keys but stop using this connection until you resume it"} disabled={Boolean(busy) || locked} onClick={() => act("pause", () => api(`connections/${c.id}/pause`, { body: { paused: !c.paused } }))}>{c.paused ? "Resume" : "Pause"}</button>}
            <button className="btn sm" onClick={() => { setOpen(!open); if (open && !c.connected) onClose?.(); }} aria-expanded={open}>{open ? "Close" : "Edit"}</button>
          </div>
        )}
        {!c.built && <button className="btn ghost sm" onClick={onClose}>Dismiss</button>}
      </div>

      {open && c.built && (
        <form className="stack" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); save(); }}>
          {c.fields.map((f: any) => (
            <label className="field" key={f.key}>
              {f.label}{f.optional ? " (optional)" : ""}
              {f.options ? (
                <select disabled={locked} value={values[f.key] ?? (f.options.some((o: any) => o.value === f.shown) ? f.shown : f.options[0].value)} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}>
                  {f.options.map((o: any) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <input
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  disabled={locked}
                  value={values[f.key] ?? ""}
                  placeholder={f.shown ? `${f.shown}${f.source === "environment" ? " (from environment)" : ""} · leave blank to keep` : f.placeholder || ""}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                />
              )}
            </label>
          ))}
          {c.id === "youtube" && (
            <div className="small muted stack">
              <p>Set-up, once: in Google Cloud Console create a project, switch on the <b>YouTube Data API v3</b>, set up the consent screen, and create an OAuth client of type <b>Web application</b> with this redirect address exactly:</p>
              <p className="mono" style={{ overflowWrap: "anywhere" }}>{redirects?.youtube}</p>
              <p>Paste the client ID and secret here, press Save, then <b>Sign in with Google</b> and pick the channel. While the Google project is in testing, add your Google account as a test user, and expect to sign in again every week; Google also keeps uploads from unverified projects private until the project passes its audit.</p>
            </div>
          )}
          {c.id === "tiktok" && (
            <div className="small muted stack">
              <p>Set-up, once, at <span className="mono">developers.tiktok.com</span>: create an app. For its Terms of Service and Privacy Policy addresses use the two below, and tick <b>Web</b> as the platform:</p>
              <p className="mono" style={{ overflowWrap: "anywhere" }}>{redirects?.publicUrl || "https://your-site"}/terms<br />{redirects?.publicUrl || "https://your-site"}/privacy</p>
              <p>TikTok then asks you to prove the site is yours. Choose the file option, open the file it gives you, and paste its name and its contents into the two verification boxes here and press Save; then press Verify at TikTok.</p>
              <p>Add <b>Login Kit</b> and the <b>Content Posting API</b> with Direct Post switched on, ask for the scopes <span className="mono">user.info.basic video.publish video.list</span>, and add this redirect address exactly:</p>
              <p className="mono" style={{ overflowWrap: "anywhere" }}>{redirects?.tiktok}</p>
              <p>Paste the client key and secret here, press Save, then <b>Sign in with TikTok</b>. Until TikTok has audited the app, every video it posts is private to the account. TikTok has no way for apps to read or answer comments, so the Replies tab leaves it out.</p>
            </div>
          )}
          {c.id === "meta" && <p className="small muted">In Meta's developer tools, create an app, add your Facebook Page, and generate a long-lived <b>Page access token</b> with the permissions listed above. Instagram needs a business or creator account linked to the Page; its account ID is shown in the Graph API Explorer under the Page's <span className="mono">instagram_business_account</span>. Meta fetches each video from this site's public address{redirects?.publicUrl ? <> (<span className="mono">{redirects.publicUrl}</span>)</> : ""}, so posting to Instagram and Facebook only works once the site is on a public https address.</p>}
          {c.id === "x" && <p className="small muted">In the X developer portal, create an app with <b>Read and Write</b> permission, then generate the access token and secret after setting that permission. How much you can post, and whether replies can be read, depends on your X API plan.</p>}
          {c.id === "higgsfield" && <p className="small muted">Create an API key at cloud.higgsfield.ai and paste the whole key into the first box. Higgsfield has many models, each with its own address: paste the path of the one you want for video and for pictures from their API docs.</p>}
          {c.id === "runway" && <p className="small muted">Create a key at dev.runwayml.com. Runway bills credits per second of video. Leave the model boxes empty to use the defaults, or name the models your plan includes.</p>}
          {c.id === "veo" && <p className="small muted">Use a Gemini API key from Google AI Studio with billing switched on. Google renames its video and image models from time to time: if Test or a generation says the model is missing, copy the current Veo model's name from AI Studio into the box.</p>}
          {c.id === "openai-media" && <p className="small muted">Sora video needs an OpenAI account with video access; pictures work on any paid key. Videos are 4, 8 or 12 seconds.</p>}
          {c.id === "synthesia" && <p className="small muted">The API key is under Integrations in Synthesia (API access depends on your plan). In the Studio, what you type becomes the presenter's script.</p>}
          {c.id === "media-other" && <p className="small muted">Ripple POSTs <span className="mono">{`{ "kind", "prompt", "seconds", "aspect", "references": [{ "type", "data" }] }`}</span> and reads back <span className="mono">{`{ "url" }`}</span> or <span className="mono">{`{ "data" }`}</span> (base64).</p>}
          {c.id === "elevenlabs" && <p className="small muted">Create a key under your ElevenLabs profile. Music needs a plan that includes it; voice-overs need a voice ID from your voice library.</p>}
          {c.id === "stability" && <p className="small muted">Create a key at platform.stability.ai. Tracks are instrumental and up to about three minutes.</p>}
          {c.id === "music-other" && <p className="small muted">Ripple POSTs <span className="mono">{`{ "kind", "prompt", "seconds" }`}</span> and reads back <span className="mono">{`{ "url" }`}</span> or <span className="mono">{`{ "data" }`}</span> (base64 audio).</p>}
          {c.id === "slack" && (
            <div className="small muted stack">
              <p>Create a Slack app with a bot token that has the <span className="mono">chat:write</span> and <span className="mono">users:read.email</span> scopes, install it, and invite it to the channel. Press Test after saving: it posts a test message and links this Slack workspace to Ripple.</p>
              <p>To ask Crest questions in Slack, also add the signing secret, switch on Event Subscriptions with the address below, and subscribe to <span className="mono">app_mention</span> and <span className="mono">message.im</span> (scopes <span className="mono">app_mentions:read</span>, <span className="mono">im:history</span>). In Slack, Crest answers and looks things up; it does not post or generate.</p>
              <p className="mono" style={{ overflowWrap: "anywhere" }}>{redirects?.slack}</p>
            </div>
          )}
          {c.brain === "compat" && c.id !== "llm-other" && <p className="small muted">Save, then press Test: it checks the key and tells you whether the model id is available.</p>}
          <div className="row">
            {c.fields.length > 0 && <button className="btn primary sm" disabled={locked || busy === "save" || Object.values(values).every((v) => !v.trim())}>{busy === "save" ? "Saving…" : "Save"}</button>}
            {c.authorization && <a className={`btn sm ${c.authorization.authorized ? "" : "primary"}`} href={`/api/oauth/${c.id}`} aria-disabled={locked || !c.authorization.ready} title={c.authorization.ready ? "" : "Save the app's keys first"} style={locked || !c.authorization.ready ? { pointerEvents: "none", opacity: 0.5 } : undefined}>{c.authorization.authorized ? "Sign in again" : c.id === "youtube" ? "Sign in with Google" : "Sign in with TikTok"}</a>}
            {c.testable && <button type="button" className="btn sm" onClick={test} disabled={locked || Boolean(busy) || c.paused || !(c.connected || c.authorization?.ready)}>{busy === "test" ? "Testing…" : "Test"}</button>}
            {c.updatedAt && <button type="button" className="btn ghost sm" onClick={remove} disabled={locked || Boolean(busy)}>Disconnect</button>}
            {c.updatedAt && <span className="small muted">Saved {fmtDate(c.updatedAt)}</span>}
          </div>
        </form>
      )}
      {result && <div className={`note ${result.ok ? "info" : "bad"}`} style={{ marginTop: 10 }}>{result.message}</div>}
    </div>
  );
}

/** What is connected, at a glance. */
function Overview() {
  const [status, setStatus] = useState<any>(null);
  useEffect(() => { api("status").then(setStatus).catch(() => {}); }, []);
  if (!status) return null;
  const makes = (kind: string) => status.tools.filter((t: any) => t.makes.includes(kind)).map((t: any) => t.name);
  const rows = [
    { label: "Brain", detail: status.llm ? status.brain : "", ok: Boolean(status.llm) },
    ...status.platforms.map((p: any) => ({ label: p.name, detail: "", ok: p.ready })),
    { label: "Video", detail: makes("video").join(", "), ok: makes("video").length > 0 },
    { label: "Music", detail: makes("music").join(", "), ok: makes("music").length > 0 },
  ];
  return (
    <section className="card conn-overview">
      <div className="conn-overview-grid">
        {rows.map((r) => (
          <div key={r.label} className="conn-overview-item">
            <span className="small muted">{r.label}</span>
            <span className={`tag ${r.ok ? "good" : ""}`}>{r.ok ? "connected" : "not connected"}</span>
            {r.detail && <span className="small" title={r.detail}>{r.detail}</span>}
          </div>
        ))}
      </div>
    </section>
  );
}

function Group({ category, data, reload }: { category: string; data: any; reload: () => void }) {
  const all: any[] = data.connectors.filter((c: any) => c.category === category);
  const [picked, setPicked] = useState<string[]>([]);
  const shown = all.filter((c) => c.connected || c.authorization?.ready || picked.includes(c.id));
  const choices = all.filter((c) => !shown.includes(c));
  const common = choices.filter((c) => !c.other);
  const other = choices.filter((c) => c.other);

  return (
    <section className={`card ${shown.length ? "wide" : "tile"}`}>
      <div className="card-head" style={{ alignItems: "flex-start" }}>
        <div>
          <h2>{category} {shown.some((c) => c.connected && !c.paused) && <span className="tag good" style={{ marginLeft: 6 }}>{shown.filter((c) => c.connected && !c.paused).length} connected</span>}{shown.some((c) => c.connected && c.paused) && <span className="tag warn" style={{ marginLeft: 6 }}>{shown.filter((c) => c.connected && c.paused).length} paused</span>}</h2>
          <p className="small muted" style={{ marginTop: 3 }}>{GROUP_NOTES[category]}</p>
        </div>
        {choices.length > 0 && (
          <select value="" onChange={(e) => e.target.value && setPicked([...picked, e.target.value])} aria-label={`Add a ${category} connection`} style={{ width: shown.length ? 230 : 190, flex: "none" }}>
            <option value="">+ Add connection…</option>
            {common.map((c) => <option key={c.id} value={c.id}>{c.name}{c.built || c.via ? "" : " (coming soon)"}</option>)}
            {other.map((c) => <option key={c.id} value={c.id}>Other (custom)…</option>)}
          </select>
        )}
      </div>
      {shown.map((c) => (
        <ConnectorCard key={c.id} c={c} redirects={{ ...data.redirects, slack: data.slackEvents, publicUrl: data.publicUrl }} locked={data.locked || !data.canManage} brain={data.brain} reload={reload} startOpen={picked.includes(c.id)} onClose={() => setPicked(picked.filter((id) => id !== c.id))} />
      ))}
    </section>
  );
}

export default function ConnectionsPage() {
  const [data, setData] = useState<any>(null);
  const reload = () => api("connections").then(setData).catch(() => {});
  useEffect(() => { reload(); }, []);
  const [flash, setFlash] = useState("");
  useEffect(() => { setFlash(new URLSearchParams(window.location.search).get("note") ?? ""); }, []);
  if (!data) return null;
  const order = ["Platforms", "Video and images", "Music and voice", "Brain (LLM)", "Team chat"];
  const categories = [...new Set<string>(data.connectors.map((c: any) => c.category))]
    // Team chat is not offered; it only shows for a workspace that already connected it, so it can be disconnected.
    .filter((c) => c !== "Team chat" || data.connectors.some((x: any) => x.category === c && x.connected))
    .sort((a, b) => order.indexOf(a) - order.indexOf(b));

  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Connections</h1>
          <p className="sub">Your accounts on each platform, the tools that make video and music, and the model behind Crest. Everything runs on your own keys, and each group has an Other option for a tool that is not listed.</p>
        </div>
      </div>

      {flash && <div className={`note ${flash.startsWith("ok:") ? "info" : "bad"}`}>{flash.replace(/^(ok|error):/, "")}</div>}
      {data.locked && <div className="note">This is the public demo, which has no login, so connections are switched off: nothing typed here is saved or used. Run Ripple yourself to connect real accounts.</div>}
      {!data.locked && !data.encrypted && <div className="note">Keys are saved on this server unencrypted. Set <span className="mono">HUB_SECRET</span> in the environment to encrypt them.</div>}
      {!data.locked && !data.canManage && <div className="note info">You can see what this workspace has connected, but only an admin can change connections and keys.</div>}
      {data.strictUrls && <div className="note info">On this server, custom endpoints and custom model addresses must be public <span className="mono">https://</span> addresses.</div>}
      {!data.locked && !data.auth && <div className="note info">Login is off, so anyone who can open this address can use these connections. That is fine on your own computer. On a shared server, switch login on with <span className="mono">HUB_AUTH=1</span>.</div>}

      <Overview />

      <div className="conn-grid">
        {categories.flatMap((category) => [<Group key={category} category={category} data={data} reload={reload} />, category === "Platforms" && <BrowserPosting key="browser" />])}
      </div>

      <CrestSources locked={data.locked || !data.canManage} />
    </div>
  );
}
