"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "@/components/client";
import Mark from "@/components/Mark";
import { markTabSignedIn } from "@/components/SessionGuard";

function Login() {
  const params = useSearchParams();
  const resetToken = params.get("reset") ?? "";
  const token = params.get("invite") ?? resetToken;
  const [state, setState] = useState<any>(null);
  const [invite, setInvite] = useState<{ email: string; workspace?: string } | null>(null);
  const [form, setForm] = useState({ email: "", password: "", code: "", workspace: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [sent, setSent] = useState(false);
  // Two-step sign-in: after the password, the code.
  const [step, setStep] = useState<{ ticket: string; method: string; sentTo: string } | null>(null);
  const [code, setCode] = useState("");
  const [stay, setStay] = useState(false);
  const [resent, setResent] = useState("");
  const enter = () => { markTabSignedIn(); window.location.href = "/"; };

  useEffect(() => {
    api("auth/state").then((s) => {
      if (!s.auth || (s.user && !token)) window.location.href = "/";
      else setState(s);
    }).catch((e) => setError(e.message));
    if (token) api(`auth/${resetToken ? "reset" : "invite"}?token=${encodeURIComponent(token)}`).then(setInvite).catch((e) => setError(e.message));
  }, [token]);

  if (!state) return <div className="auth-wrap">{error && <div className="note bad">{error}</div>}</div>;
  const mode = resetToken ? "reset" : token ? "invite" : state.needsSetup ? "setup" : forgot ? "forgot" : "login";
  const viaLink = mode === "invite" || mode === "reset";
  const set = (key: string) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (mode === "forgot") {
        await api("auth/forgot", { body: { email: form.email } });
        setSent(true);
        setBusy(false);
        return;
      }
      if (step) {
        await api("auth/verify", { body: { ticket: step.ticket, code, stay } });
        return enter();
      }
      if (mode === "reset") {
        const out = await api("auth/reset", { body: { token, password: form.password } });
        if (out.signIn) { window.location.href = "/login?changed=1"; return; }
      } else if (mode === "invite") await api("auth/accept", { body: { token, password: form.password } });
      else if (mode === "setup") await api("auth/setup", { body: form });
      else {
        const out = await api("auth/login", { body: { email: form.email, password: form.password } });
        if (out.needsCode) { setStep(out); setCode(""); setBusy(false); return; }
      }
      enter();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  if (step) {
    const resend = async () => {
      setError("");
      try { await api("auth/resend", { body: { ticket: step.ticket } }); setResent("A new code is on its way."); } catch (err) { setError((err as Error).message); }
    };
    return (
      <div className="auth-wrap">
        <form className="card auth-card stack" onSubmit={submit}>
          <div className="auth-brand"><Mark title="Ripple" />ripple</div>
          <div>
            <h1>Enter your code</h1>
            <p className="sub">
              {step.method === "totp" && "Open your authenticator app and enter the 6-digit code for Ripple."}
              {step.method === "sms" && <>We texted a 6-digit code to {step.sentTo}. It expires in 10 minutes.</>}
              {step.method === "email" && <>We emailed a 6-digit code to {step.sentTo}. It expires in 10 minutes.</>}
            </p>
          </div>
          <label className="field">Code
            <input type="text" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" required />
          </label>
          <label className="row small" style={{ gap: 8, cursor: "pointer" }}>
            <input type="checkbox" checked={stay} onChange={(e) => setStay(e.target.checked)} />
            <span>Stay logged in on this device for 30 days</span>
          </label>
          {!stay && <p className="small muted">Without this, you are signed out when you close Ripple.</p>}
          {resent && <div className="note info">{resent}</div>}
          {error && <div className="note bad">{error}</div>}
          <button className="btn primary" disabled={busy || !code.trim()} style={{ justifyContent: "center" }}>{busy ? "One moment…" : "Sign in"}</button>
          {step.method !== "totp" && <button type="button" className="btn ghost sm" style={{ justifyContent: "center" }} onClick={resend}>Send a new code</button>}
          <p className="small muted">Lost access? Enter one of your backup codes instead, or ask your admin to switch two-step sign-in off for you.</p>
          <button type="button" className="btn ghost sm" style={{ justifyContent: "center" }} onClick={() => { setStep(null); setError(""); setResent(""); }}>Back</button>
        </form>
      </div>
    );
  }

  return (
    <div className="auth-wrap">
      <form className="card auth-card stack" onSubmit={submit}>
        <div className="auth-brand"><Mark title="Ripple" />ripple</div>
        <div>
          <h1>{mode === "setup" ? "Set up this hub" : mode === "invite" ? "Accept your invite" : mode === "reset" ? "Choose a new password" : mode === "forgot" ? "Reset your password" : "Sign in"}</h1>
          <p className="sub">
            {mode === "setup" && "Create the admin account. You'll invite everyone else from the Team page."}
            {mode === "invite" && invite && <>Joining <b>{invite.workspace}</b> as {invite.email}. Choose a password.</>}
            {mode === "reset" && invite && <>For {invite.email}. Other devices will be signed out.</>}
            {mode === "login" && (state.mail ? "Accounts are by invitation." : "Accounts are by invitation. Forgot your password? Ask your admin for a reset link.")}
            {mode === "forgot" && "Enter the email you sign in with and we'll send a link to choose a new password."}
          </p>
        </div>
        {mode === "setup" && (
          <>
            <label className="field">Setup code<input type="password" value={form.code} onChange={set("code")} autoComplete="off" required /></label>
            <label className="field">Workspace name<input type="text" value={form.workspace} onChange={set("workspace")} placeholder="Your company" /></label>
          </>
        )}
        {!viaLink && <label className="field">Email<input type="text" inputMode="email" value={form.email} onChange={set("email")} autoComplete="username" required /></label>}
        {mode !== "forgot" && (
          <label className="field">Password{mode !== "login" && " (10 characters or more)"}
            <input type="password" value={form.password} onChange={set("password")} autoComplete={mode === "login" ? "current-password" : "new-password"} required />
          </label>
        )}
        {mode === "forgot" && sent && <div className="note info">If that email has an account, a reset link is on its way. It works once and expires in an hour. Check spam if it doesn't arrive.</div>}
        {params.get("closed") === "1" && mode === "login" && <div className="note info">You were signed out because Ripple was closed. Turn on two-step sign-in in Settings to be able to stay logged in.</div>}
        {params.get("changed") === "1" && mode === "login" && <div className="note info">Password changed. Sign in with it, then enter your code.</div>}
        {params.get("trial") === "closed" && <div className="note info">That trial link is switched off. Ask whoever shared it for access.</div>}
        {params.get("trial") === "full" && <div className="note info">All the trial workspaces are taken right now. Try again in a few days, or ask whoever shared the link for access.</div>}
        {params.get("demo") === "closed" && <div className="note info">That demo link has expired or was switched off. Ask whoever sent it for a new one.</div>}
        {error && <div className="note bad">{error}</div>}
        <button className="btn primary" disabled={busy || (viaLink && !invite)} style={{ justifyContent: "center" }}>
          {busy ? "One moment…" : mode === "setup" ? "Create admin account" : mode === "invite" ? "Create account" : mode === "reset" ? "Save new password" : mode === "forgot" ? (sent ? "Send again" : "Email me a reset link") : "Sign in"}
        </button>
        {mode === "login" && state.mail && <button type="button" className="btn ghost sm" style={{ justifyContent: "center" }} onClick={() => { setForgot(true); setError(""); }}>Forgot your password?</button>}
        {mode === "forgot" && <button type="button" className="btn ghost sm" style={{ justifyContent: "center" }} onClick={() => { setForgot(false); setSent(false); setError(""); }}>Back to sign in</button>}
        {mode === "setup" && <p className="small muted">The setup code is the <span className="mono">HUB_SETUP_CODE</span> value set on the server. It stops anyone else claiming a fresh install.</p>}
      </form>
    </div>
  );
}

export default function LoginPage() {
  return <Suspense><Login /></Suspense>;
}
