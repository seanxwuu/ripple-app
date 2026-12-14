"use client";

import { useState } from "react";
import { api, useLoad } from "@/components/client";

export default function AccountPage() {
  const [session] = useLoad<any>("auth/state", null);
  const [form, setForm] = useState({ current: "", password: "", again: "" });
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const user = session?.user;
  const [mailForm, setMailForm] = useState({ email: "", current: "" });
  const [mailNote, setMailNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const saveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const out = await api("auth/email", { body: mailForm });
      setMailForm({ email: "", current: "" });
      setMailNote({ text: `You now sign in as ${out.user.email}. Any other device signed in to this account has been signed out.` });
      setTimeout(() => window.location.reload(), 1500);
    } catch (err) {
      setMailNote({ text: (err as Error).message, bad: true });
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.password !== form.again) return setNote({ text: "The two new passwords don't match.", bad: true });
    try {
      await api("auth/password", { body: { current: form.current, password: form.password } });
      setForm({ current: "", password: "", again: "" });
      setNote({ text: "Password changed. Any other device signed in to this account has been signed out." });
    } catch (err) {
      setNote({ text: (err as Error).message, bad: true });
    }
  };

  if (session && !session.auth) return <div className="stack"><div className="head"><h1>Account</h1></div><div className="note info">Login is switched off on this server, so there are no accounts.</div></div>;
  if (!user) return null;
  // A visitor from the public trial link has no account yet: this is where they make one.
  if (user.trial) return <ClaimTrial />;
  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Account</h1>
          <p className="sub">{user.email} · {user.role} of {user.workspace?.name}</p>
        </div>
      </div>
      <section className="card" style={{ maxWidth: 460 }}>
        <div className="card-head"><h2>Change email</h2></div>
        <form className="stack" onSubmit={saveEmail}>
          <p className="small muted">The address you sign in with, and where invite and reset emails for you go. Currently {user.email}.</p>
          <label className="field">New email<input type="text" inputMode="email" autoComplete="email" value={mailForm.email} onChange={(e) => setMailForm({ ...mailForm, email: e.target.value })} required /></label>
          <label className="field">Current password<input type="password" autoComplete="current-password" value={mailForm.current} onChange={(e) => setMailForm({ ...mailForm, current: e.target.value })} required /></label>
          {mailNote && <div className={`note ${mailNote.bad ? "bad" : "info"}`}>{mailNote.text}</div>}
          <div><button className="btn primary">Change email</button></div>
        </form>
      </section>
      <section className="card" style={{ maxWidth: 460 }}>
        <div className="card-head"><h2>Change password</h2></div>
        <form className="stack" onSubmit={save}>
          <label className="field">Current password<input type="password" autoComplete="current-password" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} required /></label>
          <label className="field">New password (10 characters or more)<input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></label>
          <label className="field">New password again<input type="password" autoComplete="new-password" value={form.again} onChange={(e) => setForm({ ...form, again: e.target.value })} required /></label>
          {note && <div className={`note ${note.bad ? "bad" : "info"}`}>{note.text}</div>}
          <div><button className="btn primary">Change password</button></div>
        </form>
      </section>
    </div>
  );
}

function ClaimTrial() {
  const [form, setForm] = useState({ email: "", password: "", again: "" });
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const claim = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.password !== form.again) return setNote("The two passwords don't match.");
    setBusy(true);
    setNote("");
    try {
      await api("auth/claim", { body: { email: form.email, password: form.password } });
      window.location.href = "/";
    } catch (err) {
      setNote((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Create your account</h1>
          <p className="sub">You are in a trial workspace that only this browser can open. An account keeps everything you have set up here, lets you sign in from any device, and switches on sending.</p>
        </div>
      </div>
      <section className="card" style={{ maxWidth: 460 }}>
        <form className="stack" onSubmit={claim}>
          <label className="field">Email<input type="text" inputMode="email" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@company.com" required /></label>
          <label className="field">Password<input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></label>
          <label className="field">Password again<input type="password" autoComplete="new-password" value={form.again} onChange={(e) => setForm({ ...form, again: e.target.value })} required /></label>
          {note && <div className="note bad">{note}</div>}
          <div className="row"><button className="btn primary" disabled={busy}>{busy ? "Creating…" : "Create account"}</button><a className="small" href="/login">I already have an account</a></div>
        </form>
      </section>
    </div>
  );
}
