"use client";

import { fuzzy } from "@/components/fuzzy";
import { useEffect, useState } from "react";
import { api, fmtDate, fmtStamp, use24h } from "@/components/client";
import { ask, askText, tell } from "@/components/ask";

// What kind of thing happened, for the colour of its bubble: something taken away, something added,
// something changed, a problem, or someone coming and going.
function eventKind(event: string) {
  const e = event.toLowerCase();
  if (/fail|refus|denied|locked out|wrong/.test(e)) return "alarm";
  if (/delet|remov|revok|clear|wiped|switched off|stopp/.test(e)) return "gone";
  if (/add|creat|invit|setup|accept|authoriz|connected|saved|sent|pushed|started|confirmed|joined/.test(e)) return "made";
  if (/chang|renam|paus|resum|reset|lifted|lock|role|moved|edit/.test(e)) return "changed";
  return "plain";
}

export default function TeamPage() {
  const [team, setTeam] = useState<any>(null);
  const [h24] = use24h();
  const [error, setError] = useState("");
  const [form, setForm] = useState({ email: "", target: "", newWorkspace: "" });
  const [link, setLink] = useState("");
  const load = () => api("auth/team").then(setTeam).catch((e) => setError(e.message));
  // Email sending for the whole hub: invites and password reset links.
  const PRESETS: Record<string, { label: string; host: string; port: number; help: string }> = {
    gmail: { label: "Gmail or Google Workspace", host: "smtp.gmail.com", port: 465, help: "Use your full address as the username and an app password (Google Account → Security → 2-Step Verification → App passwords). Your normal password won't work." },
    outlook: { label: "Outlook or Microsoft 365", host: "smtp.office365.com", port: 587, help: "Use your full address as the username. Your organization may need to allow SMTP sign-in for the mailbox." },
    other: { label: "Another mail provider (SMTP)", host: "", port: 465, help: "Your provider's help pages list its SMTP server, port and login." },
    resend: { label: "Resend (needs your own domain)", host: "", port: 465, help: "Resend only sends from a domain you have verified with them." },
  };
  const [mail, setMail] = useState<any>(null);
  const [mailForm, setMailForm] = useState({ kind: "gmail", from: "", fromName: "Ripple", host: "smtp.gmail.com", port: "465", user: "", pass: "", resendKey: "", siteUrl: "" });
  const [mailNote, setMailNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [mailOpen, setMailOpen] = useState(false);
  const loadMail = () => api("auth/mail").then((m) => {
    setMail(m);
    const kind = m.provider === "resend" ? "resend" : m.host === "smtp.gmail.com" || !m.host ? "gmail" : m.host === "smtp.office365.com" ? "outlook" : "other";
    setMailForm({ kind, from: m.from, fromName: m.fromName, host: m.host || PRESETS[kind].host, port: String(m.port), user: m.user, pass: "", resendKey: "", siteUrl: m.siteUrl || window.location.origin });
  }).catch(() => {});
  useEffect(() => { loadMail(); }, []);
  const mailAct = async (fn: () => Promise<string>) => {
    setMailNote(null);
    try { setMailNote({ text: await fn() }); loadMail(); } catch (err) { setMailNote({ text: (err as Error).message, bad: true }); }
  };
  const saveMail = (e: React.FormEvent) => {
    e.preventDefault();
    mailAct(async () => {
      await api("auth/mail", { method: "PUT", body: { provider: mailForm.kind === "resend" ? "resend" : "smtp", from: mailForm.from, fromName: mailForm.fromName, host: mailForm.host, port: mailForm.port, user: mailForm.user || mailForm.from, pass: mailForm.pass, resendKey: mailForm.resendKey, siteUrl: mailForm.siteUrl } });
      return "Saved. Send a test to make sure it works.";
    });
  };
  // Text messages for sign-in codes, through the hub's own Twilio account.
  const [sms, setSms] = useState<any>(null);
  const [smsForm, setSmsForm] = useState({ accountSid: "", authToken: "", from: "", to: "" });
  const [smsNote, setSmsNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [smsOpen, setSmsOpen] = useState(false);
  const loadSms = () => api("auth/sms").then((m) => { setSms(m); setSmsForm((f) => ({ ...f, accountSid: m.accountSid, from: m.from, authToken: "" })); }).catch(() => {});
  useEffect(() => { loadSms(); }, []);
  const smsAct = async (fn: () => Promise<string>) => {
    setSmsNote(null);
    try { setSmsNote({ text: await fn() }); loadSms(); } catch (err) { setSmsNote({ text: (err as Error).message, bad: true }); }
  };
  const stopTwoStep = async (u: any) => {
    if (!(await ask(`Switch off two-step sign-in for ${u.email}? Do this only when you are sure it is them asking: afterwards their password alone signs them in. They are signed out everywhere.`, true))) return;
    setError("");
    try { await api("auth/twofactor/reset", { body: { userId: u.id } }); load(); } catch (err) { setError((err as Error).message); }
  };
  const renameWorkspace = async (u: any) => {
    const next = (await askText(`New name for the workspace "${u.workspace}". Everyone in it sees the new name.`, u.workspace));
    if (!next || next.trim() === u.workspace) return;
    setError("");
    try { await api(`auth/workspaces/${u.workspaceId}`, { body: { name: next.trim() } }); load(); } catch (err) { setError((err as Error).message); }
  };
  // The activity list: what is being looked for, and whether the list is open.
  const [seek, setSeek] = useState({ query: "", who: "", workspace: "", event: "" });
  const [logOpen, setLogOpen] = useState(true);
  // Which workspace's people are showing; empty for everyone.
  const [only, setOnly] = useState("");
  // The workspace being deleted, and what has been typed to confirm it.
  const [deleting, setDeleting] = useState<{ id: string; name: string; people: number; typed: string; busy?: boolean } | null>(null);
  const changeRole = async (u: any, role: string) => {
    if (!(await ask(role === "owner" ? `Make ${u.email} an owner of ${u.workspace}? Owners manage its connections and can invite and remove people.` : `Make ${u.email} an ordinary member of ${u.workspace}? They will no longer manage its connections or its people.`, true))) return;
    setError("");
    try { await api(`auth/users/${u.id}`, { body: { role } }); load(); } catch (err) { setError((err as Error).message); }
  };
  const deleteWorkspace = async () => {
    if (!deleting) return;
    setError("");
    setDeleting({ ...deleting, busy: true });
    try { await api(`auth/workspaces/${deleting.id}`, { method: "DELETE", body: { confirm: deleting.typed } }); setDeleting(null); if (only === deleting.id) setOnly(""); load(); }
    catch (err) { setError((err as Error).message); setDeleting(null); }
  };
  const changeEmail = async (u: any) => {
    const next = (await askText(`New email for ${u.email}. They will be signed out everywhere and sign in with the new address.`, u.email));
    if (!next || next.trim() === u.email) return;
    setError("");
    try { await api(`auth/users/${u.id}`, { body: { email: next.trim() } }); load(); } catch (err) { setError((err as Error).message); }
  };
  useEffect(() => { load(); }, []);

  const linkFor = (token: string, kind = "invite") => `${window.location.origin}/login?${kind}=${token}`;
  const [linkNote, setLinkNote] = useState("");
  const reset = async (u: any) => {
    setError("");
    try {
      const out = await api("auth/resets", { body: { userId: u.id } });
      setLinkNote(out.emailed ? `Reset link emailed to ${u.email}. It works once and expires in 24 hours. The link is also here if you need it.` : `${out.emailError ? `The email could not be sent (${out.emailError}) ` : ""}Password reset link for ${u.email}. Send it to them yourself. It works once and expires in 24 hours.`);
      setLink(linkFor(out.token, "reset"));
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const [role, setRole] = useState("member");
  // The invite button shows what happened: sending, then sent (green) until a new address is typed.
  const [sent, setSent] = useState<"" | "sending" | "sent" | "made">("");
  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLink("");
    setSent("sending");
    try {
      const isNew = form.target === "new";
      const out = await api("auth/invites", { body: { email: form.email, workspaceId: isNew ? "" : form.target, newWorkspace: isNew ? form.newWorkspace : "", ...(team.admin ? {} : { role }) } });
      setLinkNote(out.emailed ? `Invite emailed to ${out.email}. It works once and expires in 7 days. The link is also here if you need it.` : `${out.emailError ? `The email could not be sent (${out.emailError}) ` : ""}Send this link to them yourself. It works once and expires in 7 days.`);
      setLink(linkFor(out.token));
      setSent(out.emailed ? "sent" : "made");
      setForm({ email: "", target: form.target === "new" ? "" : form.target, newWorkspace: "" });
      load();
    } catch (err) {
      setSent("");
      setError((err as Error).message);
    }
  };
  const [demo, setDemo] = useState({ name: "", days: "14" });
  const [demoLink, setDemoLink] = useState<{ url: string; note: string } | null>(null);
  const [working, setWorking] = useState(false);
  const forever = (iso: string) => new Date(iso).getFullYear() >= 9000;
  const demoUrl = (token: string) => `${window.location.origin}/demo/${token}`;
  const createDemo = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setWorking(true);
    try {
      const out = await api("auth/demos", { body: demo });
      setDemoLink({ url: demoUrl(out.token), note: `Demo link for ${out.name}. Anyone with it gets in without an account, ${forever(out.expiresAt) ? "with no end date, until you switch the link off" : `until ${fmtDate(out.expiresAt)}`}.` });
      setDemo({ name: "", days: demo.days });
      load();
    } catch (err) {
      setError((err as Error).message);
    }
    setWorking(false);
  };
  const demoAct = async (d: any, action: string, message?: string) => {
    if (message && !(await ask(message, true))) return;
    setError("");
    try {
      if (action === "delete") await api(`auth/demos/${d.id}`, { method: "DELETE" });
      else {
        const out = await api(`auth/demos/${d.id}`, { body: { action, days: demo.days } });
        if (action === "link") setDemoLink({ url: demoUrl(out.token), note: `New link for ${d.name}. The old one no longer works.` });
      }
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const act = async (path: string, message: string) => {
    if (!(await ask(message, true))) return;
    try {
      await api(path, { method: "DELETE" });
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (!team) return <div className="stack"><div className="head"><h1>Admin</h1></div>{error && <div className="note bad">{error}</div>}</div>;
  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Admin</h1>
          <p className="sub">{team.admin ? "Accounts are by invitation. Invite teammates into your workspace, or create a separate workspace for a client: they get their own library, posts, platform accounts, connections and keys, and can't see yours. The first person in a client workspace is its owner: they manage its connections and can invite and remove their own team. Anyone added later is a member." : `Accounts are by invitation. Invite people into ${team.workspaces[0]?.name ?? "your workspace"}. Members use everything in it; owners can also manage its connections and its team.`}</p>
        </div>
      </div>
      {error && <div className="note bad">{error}</div>}

      <section className="card">
        <div className="card-head"><div><h2>Invite someone</h2><span className="small muted">A teammate works in the same workspace as you: the same library, posts, insights and replies, and the same connected platforms and tools. Members can make videos, draft and send posts; only owners and admins change connections, the brand and its profiles, and the auto-reply settings. Each person's Crest chats are their own.</span></div></div>
        <form className="row" onSubmit={invite} style={{ alignItems: "flex-end" }}>
          <label className="field grow" style={{ minWidth: 220 }}>Email
            <input type="text" inputMode="email" value={form.email} onChange={(e) => { setForm({ ...form, email: e.target.value }); if (sent !== "sending") setSent(""); }} placeholder="name@company.com" required />
          </label>
          {team.admin ? (
          <label className="field" style={{ width: 240 }}>Workspace
            <select value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })}>
              <option value="">My workspace</option>
              {team.workspaces.filter((w: any) => w.id !== "local").map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}
              <option value="new">New client workspace…</option>
            </select>
          </label>
          ) : (
          <label className="field" style={{ width: 200 }}>Role
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="member">Member</option>
              <option value="owner">Owner</option>
            </select>
          </label>
          )}
          {form.target === "new" && (
            <label className="field" style={{ width: 220 }}>Workspace name
              <input type="text" value={form.newWorkspace} onChange={(e) => setForm({ ...form, newWorkspace: e.target.value })} placeholder="Client name" required />
            </label>
          )}
          <button className={`btn ${sent === "sent" || sent === "made" ? "sent" : "primary"}`} disabled={sent === "sending"} aria-live="polite">{sent === "sending" ? "Sending…" : sent === "sent" ? "✓ Invite sent" : sent === "made" ? "✓ Link created" : "Send invite link"}</button>
        </form>
        {link && (
          <div className="note info" style={{ marginTop: 12 }}>
            {linkNote}
            <div className="row" style={{ marginTop: 6 }}>
              <span className="mono grow" style={{ overflowWrap: "anywhere" }}>{link}</span>
              <button className="btn sm" onClick={() => navigator.clipboard?.writeText(link)}>Copy</button>
            </div>
          </div>
        )}
      </section>

      {team.admin && (<>
      <section className="card">
        <div className="card-head">
          <div><h2>Email sending</h2><span className="small muted">Lets the hub email invites and password reset links, and turns on "Forgot your password?" on the sign-in page</span></div>
          <div className="row">
            <span className={`tag ${mail?.ready ? "good" : ""}`}>{mail?.ready ? `On · from ${mail.from}` : "Off · links are copied by hand"}</span>
            <button className="btn sm" onClick={() => setMailOpen(!mailOpen)}>{mailOpen ? "Close" : mail?.ready ? "Change" : "Set up"}</button>
          </div>
        </div>
        {mailOpen && mail && (
          <form className="stack" onSubmit={saveMail} style={{ maxWidth: 640 }}>
            <label className="field">Send with
              <select value={mailForm.kind} onChange={(e) => setMailForm({ ...mailForm, kind: e.target.value, host: PRESETS[e.target.value].host || (e.target.value === "other" ? "" : mailForm.host), port: String(PRESETS[e.target.value].port) })}>
                {Object.entries(PRESETS).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
              </select>
            </label>
            <p className="small muted">{PRESETS[mailForm.kind].help}</p>
            <div className="row">
              <label className="field grow">Send from this address<input type="text" inputMode="email" value={mailForm.from} onChange={(e) => setMailForm({ ...mailForm, from: e.target.value })} placeholder="you@gmail.com" required /></label>
              <label className="field" style={{ width: 200 }}>Sender name<input type="text" value={mailForm.fromName} onChange={(e) => setMailForm({ ...mailForm, fromName: e.target.value })} /></label>
            </div>
            {mailForm.kind === "resend" ? (
              <label className="field">Resend API key<input type="password" autoComplete="off" value={mailForm.resendKey} onChange={(e) => setMailForm({ ...mailForm, resendKey: e.target.value })} placeholder={mail.hasResendKey ? "Saved. Leave blank to keep it." : ""} /></label>
            ) : (
              <>
                {mailForm.kind === "other" && (
                  <div className="row">
                    <label className="field grow">SMTP server<input type="text" value={mailForm.host} onChange={(e) => setMailForm({ ...mailForm, host: e.target.value })} placeholder="smtp.yourprovider.com" required /></label>
                    <label className="field" style={{ width: 120 }}>Port<input type="number" value={mailForm.port} onChange={(e) => setMailForm({ ...mailForm, port: e.target.value })} /></label>
                  </div>
                )}
                <div className="row">
                  <label className="field grow">Username<input type="text" value={mailForm.user} onChange={(e) => setMailForm({ ...mailForm, user: e.target.value })} placeholder="Same as the address, usually" /></label>
                  <label className="field grow">{mailForm.kind === "gmail" ? "App password" : "Password"}<input type="password" autoComplete="off" value={mailForm.pass} onChange={(e) => setMailForm({ ...mailForm, pass: e.target.value })} placeholder={mail.hasPass ? "Saved. Leave blank to keep it." : ""} /></label>
                </div>
              </>
            )}
            <label className="field">This hub's address, used for the links in emails
              <input type="text" value={mailForm.siteUrl} onChange={(e) => setMailForm({ ...mailForm, siteUrl: e.target.value })} disabled={mail.siteUrlFixed} />
            </label>
            {mailNote && <div className={`note ${mailNote.bad ? "bad" : "info"}`}>{mailNote.text}</div>}
            <div className="row">
              <button className="btn primary">Save</button>
              <button type="button" className="btn" disabled={!mail.ready} onClick={() => mailAct(async () => { const out = await api("auth/mail-test", { method: "POST" }); return `Test sent to ${out.to}. If it doesn't arrive in a minute, check spam.`; })}>Send me a test</button>
              {mail.ready && <button type="button" className="btn ghost" onClick={async () => (await ask("Switch off email sending? Invites and reset links go back to being copied by hand, and \"Forgot your password?\" disappears from the sign-in page.", true)) && mailAct(async () => { await api("auth/mail", { method: "DELETE" }); return "Email sending is off."; })}>Switch off</button>}
            </div>
          </form>
        )}
      </section>
      <section className="card">
        <div className="card-head">
          <div><h2>Text messages</h2><span className="small muted">Lets people get their sign-in code by text. Uses your own Twilio account; Twilio charges per message.</span></div>
          <div className="row">
            <span className={`tag ${sms?.ready ? "good" : ""}`}>{sms?.ready ? `On · from ${sms.from}` : "Off · authenticator app and email codes still work"}</span>
            <button className="btn sm" onClick={() => setSmsOpen(!smsOpen)}>{smsOpen ? "Close" : sms?.ready ? "Change" : "Set up"}</button>
          </div>
        </div>
        {smsOpen && sms && (
          <form className="stack" style={{ maxWidth: 640 }} onSubmit={(e) => { e.preventDefault(); smsAct(async () => { await api("auth/sms", { method: "PUT", body: smsForm }); return "Saved. Send yourself a test below."; }); }}>
            <p className="small muted">In the Twilio console, copy the Account SID and Auth Token from the first page, and buy or pick a phone number that can send SMS.</p>
            <div className="row" style={{ alignItems: "flex-end" }}>
              <label className="field grow">Account SID<input type="text" value={smsForm.accountSid} onChange={(e) => setSmsForm({ ...smsForm, accountSid: e.target.value })} placeholder="AC…" required /></label>
              <label className="field grow">Auth token<input type="password" autoComplete="off" value={smsForm.authToken} onChange={(e) => setSmsForm({ ...smsForm, authToken: e.target.value })} placeholder={sms.hasToken ? "Saved · leave blank to keep" : ""} /></label>
            </div>
            <label className="field" style={{ maxWidth: 280 }}>Send from this Twilio number<input type="text" inputMode="tel" value={smsForm.from} onChange={(e) => setSmsForm({ ...smsForm, from: e.target.value })} placeholder="+14155550123" required /></label>
            <div className="row" style={{ alignItems: "flex-end" }}>
              <button className="btn primary sm">Save</button>
              {sms.ready && <>
                <label className="field" style={{ width: 220 }}>Test number<input type="text" inputMode="tel" value={smsForm.to} onChange={(e) => setSmsForm({ ...smsForm, to: e.target.value })} placeholder="+14155550123" /></label>
                <button type="button" className="btn sm" disabled={!smsForm.to.trim()} onClick={() => smsAct(async () => { const out = await api("auth/sms-test", { body: { to: smsForm.to } }); return `Test text sent to ${out.to}.`; })}>Send test</button>
                <button type="button" className="btn ghost sm" onClick={async () => (await ask("Switch text messages off? People who get their code by text will not be able to sign in until it is back on or you switch two-step off for them.", true)) && smsAct(async () => { await api("auth/sms", { method: "DELETE" }); return "Text messages are off."; })}>Switch off</button>
              </>}
            </div>
          </form>
        )}
        {smsNote && <div className={`note ${smsNote.bad ? "bad" : "info"}`} style={{ marginTop: 10 }}>{smsNote.text}</div>}
      </section>


      <TrialLink />

      <section className="card">
        <div className="card-head"><h2>Demo workspaces</h2><span className="small muted">Opened with a link instead of an account</span></div>
        <p className="small muted" style={{ marginBottom: 12 }}>A demo is the full product in its own workspace. Whoever has the link can use everything and connect their own tools and keys, at their own cost; they can't see any other workspace. To pay for a tool yourself, open the link, connect it, then lock connections so visitors can use it but not change it. Switch the link off, reset the demo to its starting data, or delete it here. Opening a link while you are signed in does not change your own sign-in: you get a note with the option to view it in a private window.</p>
        <form className="row" onSubmit={createDemo} style={{ alignItems: "flex-end" }}>
          <label className="field grow" style={{ minWidth: 180 }}>Name
            <input type="text" value={demo.name} onChange={(e) => setDemo({ ...demo, name: e.target.value })} placeholder="Company the demo is for" />
          </label>
          <label className="field" style={{ width: 130 }}>Link lasts
            <select value={demo.days} onChange={(e) => setDemo({ ...demo, days: e.target.value })} style={demo.days === "forever" ? { color: "#e5484d", borderColor: "#e5484d" } : undefined}>
              <option value="3">3 days</option><option value="7">7 days</option><option value="14">14 days</option><option value="30">30 days</option><option value="90">90 days</option><option value="forever" style={{ color: "#e5484d" }}>Forever</option>
            </select>
          </label>
          <button className="btn primary" disabled={working}>{working ? "Creating…" : "Create demo"}</button>
        </form>
        {demo.days === "forever" && <p className="small" style={{ marginTop: 8, color: "#e5484d" }}>This link never expires. Anyone who has it can get in until you switch the link off or delete the demo. They connect and pay for their own tools.</p>}
        {demoLink && (
          <div className="note info" style={{ marginTop: 12 }}>
            {demoLink.note}
            <div className="row" style={{ marginTop: 6 }}>
              <span className="mono grow" style={{ overflowWrap: "anywhere" }}>{demoLink.url}</span>
              <button className="btn sm" onClick={() => navigator.clipboard?.writeText(demoLink.url)}>Copy</button>
            </div>
          </div>
        )}
        {team.demos.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 14 }}>
            <table>
              <thead><tr><th>Demo</th><th>Link</th><th>Opened</th><th /></tr></thead>
              <tbody>
                {team.demos.map((d: any) => (
                  <tr key={d.id}>
                    <td>{d.name} {d.locked && <span className="tag">connections locked</span>}</td>
                    <td>{d.link ? (forever(d.link.expiresAt) ? <span className="tag bad">on · never expires</span> : <span className="tag good">on · expires {fmtDate(d.link.expiresAt)}</span>) : <span className="tag">off</span>}</td>
                    <td>{d.link?.opens ? `${d.link.opens} time${d.link.opens === 1 ? "" : "s"}, last ${fmtDate(d.link.lastOpenedAt)}` : "Not yet"}</td>
                    <td className="actions">
                      {d.link && <button className="btn sm" onClick={() => setDemoLink({ url: demoUrl(d.link.token), note: `Demo link for ${d.name}.` })}>Show link</button>}
                      <button className="btn sm" onClick={() => demoAct(d, "link", d.link ? `Make a new link for ${d.name}? The current link stops working.` : undefined)}>{d.link ? "New link" : "Turn link on"}</button>
                      {d.link && <button className="btn ghost sm" onClick={() => demoAct(d, "revoke", `Switch off the link for ${d.name}? Anyone using it is locked out straight away. The demo's data is kept.`)}>Switch off</button>}
                      <button className="btn ghost sm" title="When locked, people using the link can use the connected tools but can't add, change or remove them" onClick={() => demoAct(d, d.locked ? "unlock" : "lock")}>{d.locked ? "Unlock connections" : "Lock connections"}</button>
                      <button className="btn ghost sm" onClick={() => demoAct(d, "reset", `Reset ${d.name}? Everything in it is erased, including any tools and keys connected there, and its starting data is loaded again.`)}>Reset</button>
                      <button className="btn ghost sm" onClick={() => demoAct(d, "delete", `Delete ${d.name}? The workspace, its link and everything in it are erased. This can't be undone.`)}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      </>)}

      {team.admin && team.overview?.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Workspaces</h2><span className="small muted">{team.overview.length} in all · each has its own library, posts, connections and people</span></div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Workspace</th><th>People</th><th>Owner</th><th>Created</th><th /></tr></thead>
              <tbody>
                {team.overview.map((w: any) => (
                  <tr key={w.id}>
                    <td><b>{w.name}</b> {w.yours && <span className="tag">yours</span>} {w.kind && <span className="tag">{w.kind}</span>}</td>
                    <td>{w.people}{w.invites ? <span className="small muted"> · {w.invites} invited</span> : null}</td>
                    <td style={{ whiteSpace: "normal" }}>{w.owners.length ? w.owners.join(", ") : <span className="muted">No owner</span>}</td>
                    <td className="small muted">{new Date(w.createdAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}</td>
                    <td className="actions">
                      {!w.yours && !w.open && w.kind !== "trial" && <button className="btn sm primary" title="Work inside this workspace to set things up or fix something. Recorded in its activity." onClick={async () => { if (!(await ask(`Open ${w.name}? You will be working inside their workspace: what you change there changes it for them. It is recorded in their activity, and a bar at the top takes you back.`, true))) return; try { await api("auth/visit", { method: "POST", body: { workspaceId: w.id } }); window.location.href = "/"; } catch (e: any) { tell(e.message); } }}>Open</button>}
                      {w.open && <span className="tag warn">You are in here</span>}
                      <button className="btn sm" onClick={() => { setOnly(w.id); document.getElementById("people")?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>Show people</button>
                      <button className="btn sm" onClick={() => renameWorkspace({ workspace: w.name, workspaceId: w.id })}>Rename</button>
                      {!w.yours && <button className="btn ghost sm" onClick={() => setDeleting({ id: w.id, name: w.name, people: w.people, typed: "" })}>Delete</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {deleting && (
        <div className="scrim-modal" onClick={() => !deleting.busy && setDeleting(null)}>
          <div className="modal card stack" role="alertdialog" aria-label={`Delete ${deleting.name}`} onClick={(e) => e.stopPropagation()} style={{ width: "min(520px, 100%)" }}>
            <h2 style={{ fontFamily: "var(--serif)" }}>Delete {deleting.name}?</h2>
            <div className="note bad">This erases the workspace for good: its library, posts, replies, connections and keys, Crest's sources, and the account{deleting.people === 1 ? "" : "s"} of the {deleting.people} {deleting.people === 1 ? "person" : "people"} in it. It can't be undone.</div>
            <label className="field">To confirm, type <b>Delete {deleting.name}</b>
              <input type="text" autoFocus value={deleting.typed} onChange={(e) => setDeleting({ ...deleting, typed: e.target.value })} placeholder={`Delete ${deleting.name}`} onKeyDown={(e) => { if (e.key === "Enter" && deleting.typed.trim() === `Delete ${deleting.name}`) deleteWorkspace(); }} />
            </label>
            <div className="row">
              <button className="btn danger" disabled={deleting.busy || deleting.typed.trim() !== `Delete ${deleting.name}`} onClick={deleteWorkspace}>{deleting.busy ? "Deleting…" : "Delete this workspace"}</button>
              <button className="btn" disabled={deleting.busy} onClick={() => setDeleting(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      <section className="card" id="people">
        <div className="card-head">
          <h2>People</h2>
          {team.overview?.length > 1 && (
            <label className="field" style={{ width: 260 }}>
              <select value={only} onChange={(e) => setOnly(e.target.value)} aria-label="Show the people in one workspace">
                <option value="">All workspaces · {team.users.length} {team.users.length === 1 ? "person" : "people"}</option>
                {team.overview.map((w: any) => <option key={w.id} value={w.id}>{w.name} · {w.people}</option>)}
              </select>
            </label>
          )}
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Email</th><th>Workspace</th><th>Role</th><th /></tr></thead>
            <tbody>
              {team.users.filter((u: any) => !only || u.workspaceId === only).map((u: any) => (
                <tr key={u.id}>
                  <td>{u.email} {u.you && <span className="tag">you</span>} {u.twoFactor && <span className="tag good">two-step</span>}</td>
                  <td><span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>{u.workspace}<button type="button" className="btn sm" onClick={() => renameWorkspace(u)} title="Rename this workspace">Rename</button></span></td>
                  <td>{team.admin && !u.you && u.role !== "admin" ? (
                    <select value={u.role} onChange={(e) => changeRole(u, e.target.value)} aria-label={`Role of ${u.email}`} style={{ width: "auto", padding: "4px 28px 4px 10px" }}><option value="owner">owner</option><option value="member">member</option></select>
                  ) : u.role}</td>
                  <td className="actions">{!u.you && <button className="btn sm" onClick={() => reset(u)}>Reset link</button>}{!u.you && <button className="btn sm" onClick={() => changeEmail(u)}>Change email</button>}{!u.you && u.twoFactor && <button className="btn sm" onClick={() => stopTwoStep(u)}>Switch off two-step</button>}{!u.you && <button className="btn ghost sm" onClick={() => act(`auth/users/${u.id}`, `Remove ${u.email}? They will no longer be able to sign in.${" The workspace's library, posts and connections stay as they are."}`)}>Remove</button>}</td>
                </tr>
              ))}
              {team.invites.filter((i: any) => !only || i.workspace === team.overview?.find((w: any) => w.id === only)?.name).map((i: any) => (
                <tr key={i.token}>
                  <td>{i.email} <span className="tag warn">invited · expires {fmtDate(i.expiresAt)}</span></td>
                  <td>{i.workspace}</td>
                  <td>{i.role}</td>
                  <td className="actions">
                    <button className="btn sm" onClick={() => { setLinkNote("Send this link to them yourself. It works once."); setLink(linkFor(i.token)); window.scrollTo({ top: 0 }); }}>Show link</button>
                    <button className="btn ghost sm" onClick={() => act(`auth/invites/${i.token}`, `Cancel the invite for ${i.email}?`)}>Cancel</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        {(() => {
          const all: any[] = team.audit;
          const unique = (key: string) => [...new Set(all.map((a) => a[key] as string))].filter(Boolean).sort((a, b) => a.localeCompare(b));
          const q = seek.query.trim();
          const shown = all
            .filter((a) => (!seek.who || a.who === seek.who) && (!seek.workspace || a.workspace === seek.workspace) && (!seek.event || a.event === seek.event))
            .map((a, n) => ({ a, n, score: q ? fuzzy(q, `${a.who} ${a.workspace} ${a.event} ${a.detail} ${fmtStamp(a.at, h24)}`) : 1 }))
            .filter((x) => x.score > 0).sort((x, y) => y.score - x.score || x.n - y.n).map((x) => x.a);
          const filtering = Boolean(q || seek.who || seek.workspace || seek.event);
          return (
            <>
              <div className="card-head">
                <h2>Activity</h2>
                <div className="row" style={{ flex: "none" }}>
                  <span className="small muted">{filtering ? `${shown.length} of ${all.length}` : team.admin ? `Last ${all.length} security-relevant events across all workspaces` : "Recent sign-in and team events in your workspace"}</span>
                  <button type="button" className="btn sm" aria-expanded={logOpen} onClick={() => setLogOpen(!logOpen)}>{logOpen ? "Hide list" : "Show list"}</button>
                </div>
              </div>
              {logOpen && (
                <>
                  <div className="log-filter">
                    <input type="text" value={seek.query} onChange={(e) => setSeek({ ...seek, query: e.target.value })} placeholder="Search who, what or the detail (typos are fine)" aria-label="Search the activity" />
                    <select value={seek.who} onChange={(e) => setSeek({ ...seek, who: e.target.value })} aria-label="Who"><option value="">Anyone</option>{unique("who").map((v) => <option key={v} value={v}>{v}</option>)}</select>
                    {team.admin && <select value={seek.workspace} onChange={(e) => setSeek({ ...seek, workspace: e.target.value })} aria-label="Workspace"><option value="">All workspaces</option>{unique("workspace").map((v) => <option key={v} value={v}>{v}</option>)}</select>}
                    <select value={seek.event} onChange={(e) => setSeek({ ...seek, event: e.target.value })} aria-label="Event"><option value="">All events</option>{unique("event").map((v) => <option key={v} value={v}>{v}</option>)}</select>
                    {filtering && <button type="button" className="btn sm" onClick={() => setSeek({ query: "", who: "", workspace: "", event: "" })}>Clear</button>}
                  </div>
                  <div className="table-wrap log-box">
                    <table>
                      <thead><tr><th>When</th><th>Who</th><th>Workspace</th><th>Event</th><th>Detail</th></tr></thead>
                      <tbody>
                        {shown.length === 0 && <tr><td colSpan={5} className="empty">{all.length ? "Nothing matches." : "Nothing yet."}</td></tr>}
                        {shown.map((a: any, i: number) => (
                          <tr key={i}>
                            <td style={{ whiteSpace: "nowrap" }}>{fmtStamp(a.at, h24)}</td>
                            <td>{a.who}</td><td>{a.workspace}</td>
                            <td><button type="button" className={`event ${eventKind(a.event)}`} title="Show only this kind of event" onClick={() => setSeek({ ...seek, event: seek.event === a.event ? "" : a.event })}>{a.event}</button></td>
                            <td className="muted" style={{ whiteSpace: "normal" }}>{a.detail}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          );
        })()}
      </section>
    </div>
  );
}

// The public trial link: one link to post anywhere, a private workspace for each visitor.
function TrialLink() {
  const [data, setData] = useState<any>(null);
  const [form, setForm] = useState<any>(null);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const load = () => api("auth/trial").then((d) => { setData(d); setForm((f: any) => f ?? { cap: String(d.link.cap), idleDays: String(d.link.idleDays), listCap: String(d.link.listCap) }); }).catch(() => {});
  useEffect(() => { load(); }, []);
  const run = async (fn: () => Promise<string | void>) => { setNote(null); try { const text = await fn(); if (text) setNote({ text }); await load(); } catch (e) { setNote({ text: (e as Error).message, bad: true }); } };
  if (!data || !form) return null;
  const url = data.link.token ? `${window.location.origin}/try/${data.link.token}` : "";
  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <section className="card">
      <div className="card-head">
        <div><h2>Public trial link</h2><span className="small muted">One link you can post anywhere. Everyone who opens it gets a private workspace of their own.</span></div>
        <span className={`tag ${data.link.enabled && url ? "good" : ""}`}>{data.link.enabled && url ? `On · ${data.unclaimed} of ${data.link.cap} trial workspaces in use` : "Off"}</span>
      </div>
      <p className="small" style={{ marginBottom: 12 }}>Each visitor starts in a blank workspace that only their browser can open, so nothing one person connects or uploads is visible to another. They use their own keys, at their own cost. A trial workspace cannot post until its visitor creates an account. Ones nobody made an account in are deleted after sitting unused.</p>
      <form className="row" style={{ alignItems: "flex-end" }} onSubmit={(e) => { e.preventDefault(); run(async () => { await api("auth/trial", { method: "PUT", body: { ...form, enabled: true } }); return url ? "Saved." : "The link is on. Copy it below."; }); }}>
        <label className="field" style={{ width: 200 }} title="New visitors are turned away once this many trial workspaces without an account exist.">Trial workspaces at once<input type="number" min={1} max={5000} value={form.cap} onChange={(e) => setForm({ ...form, cap: e.target.value })} /></label>
        <label className="field" style={{ width: 190 }}>Largest list (accounts)<input type="number" min={10} value={form.listCap} onChange={(e) => setForm({ ...form, listCap: e.target.value })} /></label>
        <label className="field" style={{ width: 210 }}>Delete if unused for (days)<input type="number" min={1} max={365} value={form.idleDays} onChange={(e) => setForm({ ...form, idleDays: e.target.value })} /></label>
        <button className="btn primary">{data.link.enabled && url ? "Save" : "Turn the link on"}</button>
        {data.link.enabled && url && <button type="button" className="btn ghost" onClick={async () => (await ask("Switch the trial link off? Nobody new can start a trial. People already in a trial keep theirs.", true)) && run(async () => { await api("auth/trial", { method: "PUT", body: { enabled: false } }); return "The link is off."; })}>Switch off</button>}
        {url && <button type="button" className="btn ghost" onClick={async () => (await ask("Make a new link? The current one stops working for new visitors. People already in a trial keep theirs.", true)) && run(async () => { await api("auth/trial", { method: "PUT", body: { newLink: true } }); return "New link made. The old one no longer starts trials."; })}>New link</button>}
      </form>
      {note && <p className="small" style={{ marginTop: 8, color: note.bad ? "var(--bad)" : "var(--accent-text)" }}>{note.text}</p>}
      {data.link.enabled && url && (
        <div className="note info" style={{ marginTop: 12 }}>
          Share this link. Opened {data.link.opens} time{data.link.opens === 1 ? "" : "s"} so far.
          <div className="row" style={{ marginTop: 6 }}>
            <span className="mono grow" style={{ overflowWrap: "anywhere" }}>{url}</span>
            <button className="btn sm" onClick={() => navigator.clipboard?.writeText(url)}>Copy</button>
          </div>
        </div>
      )}
      {data.workspaces.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 14 }}>
          <table>
            <thead><tr><th>Trial workspace</th><th>Started</th><th>Last used</th><th>Account</th><th /></tr></thead>
            <tbody>
              {data.workspaces.map((w: any) => (
                <tr key={w.id}>
                  <td>{w.name}</td><td>{day(w.createdAt)}</td><td>{day(w.seenAt)}</td>
                  <td>{w.account || <span className="muted">none yet</span>}</td>
                  <td className="actions">
                    <button className="btn sm" title="Make it an ordinary workspace: no list cap, never cleared for being unused" onClick={async () => (await ask(`Lift the trial limits on ${w.name}? It becomes an ordinary workspace.`, true)) && run(async () => { await api(`auth/trial/${w.id}`, { body: { action: "lift" } }); })}>Lift limits</button>
                    <button className="btn ghost sm" onClick={async () => (await ask(`Delete ${w.name}? Everything in it is erased${w.account ? `, including the account ${w.account}` : ""}. This can't be undone.`, true)) && run(async () => { await api(`auth/trial/${w.id}`, { body: { action: "delete" } }); })}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
