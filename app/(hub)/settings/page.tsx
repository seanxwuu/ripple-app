"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import NotificationSettings from "@/components/NotificationSettings";
import UsageCard from "@/components/UsageCard";
import { api, fmtDate, fmtStamp, use24h, useLoad, useTheme } from "@/components/client";
import { currentLanguage, LANGUAGES, setLanguage } from "@/components/Translator";
import { useConfirms } from "@/components/ask";

/** A two-way switch: the knob sits on whichever side is in use, and a click flips it. */
function Flip({ left, right, isRight, onFlip, label }: { left: string; right: string; isRight: boolean; onFlip: () => void; label: string }) {
  return (
    <button type="button" className={`flip ${isRight ? "right" : ""}`} role="switch" aria-checked={isRight} aria-label={`${label}: ${isRight ? right : left}. Press to switch to ${isRight ? left : right}.`} onClick={onFlip}>
      <b className={isRight ? "" : "on"}>{left}</b>
      <i />
      <b className={isRight ? "on" : ""}>{right}</b>
    </button>
  );
}

const METHOD_NAMES: Record<string, string> = { totp: "Authenticator app", sms: "Text message", email: "Email" };

/** Two-step sign-in: switch it on with an authenticator app, a text message or an email code. */
function TwoStep({ session, reload }: { session: any; reload: () => void }) {
  const tf = session.user.twoFactor;
  const offered: string[] = session.twoStepMethods ?? ["totp"];
  const [method, setMethod] = useState("totp");
  const [phone, setPhone] = useState("");
  const [started, setStarted] = useState<any>(null);
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState<string[] | null>(null);
  const [password, setPassword] = useState("");
  const [turningOff, setTurningOff] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setNote(""); try { await fn(); } catch (e) { setNote((e as Error).message); } setBusy(false); };

  if (backup) {
    return (
      <div className="stack">
        <div className="note info">Two-step sign-in is on. Save these backup codes somewhere safe now: each works once if you lose your {tf?.method === "email" ? "inbox" : "phone"}, and they are not shown again.</div>
        <div className="backup-codes mono">{backup.map((c) => <span key={c}>{c}</span>)}</div>
        <div className="row">
          <button type="button" className="btn sm" onClick={() => navigator.clipboard?.writeText(backup.join("\n"))}>Copy</button>
          <button type="button" className="btn primary sm" onClick={() => setBackup(null)}>I saved them</button>
        </div>
      </div>
    );
  }

  if (tf?.on) {
    return (
      <div className="stack">
        <div className="setting">
          <div>
            <b>On · {METHOD_NAMES[tf.method]}{tf.phone ? ` to ${tf.phone}` : ""}</b>
            <p className="small muted">Since {fmtDate(tf.enabledAt)}. {tf.backupLeft} backup code{tf.backupLeft === 1 ? "" : "s"} left. When you sign in you can choose to stay logged in on that device.</p>
          </div>
          <button type="button" className="btn sm" onClick={() => setTurningOff(!turningOff)}>{turningOff ? "Cancel" : "Switch off"}</button>
        </div>
        {turningOff && (
          <form className="row" style={{ alignItems: "flex-end" }} onSubmit={(e) => { e.preventDefault(); run(async () => { await api("auth/twofactor/off", { body: { password } }); setPassword(""); setTurningOff(false); reload(); }); }}>
            <label className="field grow">Your password, to confirm<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
            <button className="btn sm" disabled={busy}>Switch off two-step sign-in</button>
          </form>
        )}
        {note && <div className="note bad">{note}</div>}
      </div>
    );
  }

  return (
    <div className="stack">
      <p className="small muted">After your password, Ripple asks for a code only you can get. It also unlocks "Stay logged in": without it, you are signed out whenever you close Ripple.</p>
      {!started && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run(async () => { setStarted(await api("auth/twofactor/start", { body: { method, phone } })); setCode(""); }); }}>
          <div className="seg">
            {["totp", "sms", "email"].map((m) => <button type="button" key={m} className={method === m ? "on" : ""} disabled={!offered.includes(m)} title={offered.includes(m) ? "" : m === "sms" ? "Your admin has not set up text messages on this hub" : "This hub can't send email yet"} onClick={() => setMethod(m)}>{METHOD_NAMES[m]}</button>)}
          </div>
          <p className="small muted">
            {method === "totp" && "The strongest choice. Works with Google Authenticator, Microsoft Authenticator, 1Password, Authy and similar apps, even with no signal."}
            {method === "sms" && "A code is texted to your phone each time you sign in."}
            {method === "email" && `A code is emailed to ${session.user.email} each time you sign in. Use this if you have no phone to hand; it is only as safe as your inbox.`}
          </p>
          {method === "sms" && <label className="field" style={{ maxWidth: 280 }}>Mobile number, with country code<input type="text" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+14155550123" required /></label>}
          <div><button className="btn primary sm" disabled={busy}>{busy ? "One moment…" : method === "totp" ? "Show the QR code" : "Send me a code"}</button></div>
        </form>
      )}
      {started && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run(async () => { const out = await api("auth/twofactor/confirm", { body: { code } }); setStarted(null); setBackup(out.backupCodes); reload(); }); }}>
          {started.method === "totp" ? (
            <div className="row" style={{ alignItems: "flex-start", gap: 18, flexWrap: "wrap" }}>
              <img src={started.qr} alt="QR code to scan with your authenticator app" width={180} height={180} style={{ borderRadius: 10, background: "#fff", padding: 6 }} />
              <div className="stack small" style={{ maxWidth: 320 }}>
                <p>1. Open your authenticator app and scan this code.</p>
                <p>2. Can't scan? Add an account by hand with this key:<br /><span className="mono">{started.secret}</span></p>
                <p>3. Enter the 6-digit code the app shows.</p>
              </div>
            </div>
          ) : (
            <p className="small">We sent a 6-digit code to {started.sentTo}. It expires in 10 minutes.</p>
          )}
          <div className="row" style={{ alignItems: "flex-end" }}>
            <label className="field" style={{ width: 160 }}>Code<input type="text" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" required /></label>
            <button className="btn primary sm" disabled={busy}>Switch on</button>
            <button type="button" className="btn ghost sm" onClick={() => { setStarted(null); setNote(""); }}>Back</button>
          </div>
        </form>
      )}
      {note && <div className="note bad">{note}</div>}
    </div>
  );
}

export default function SettingsPage() {
  const [session, reloadSession] = useLoad<any>("auth/state", null);
  const [status] = useLoad<any>("status", null);
  const [h24, setH24] = use24h();
  const [confirms, setConfirms] = useConfirms();
  const [theme, setTheme] = useTheme();
  const [lang, setLang] = useState("en");
  useEffect(() => { setLang(currentLanguage()); }, []);
  // What "follow the device" comes out as right now.
  const [deviceDark, setDeviceDark] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const read = () => setDeviceDark(query.matches);
    read();
    query.addEventListener("change", read);
    return () => query.removeEventListener("change", read);
  }, []);
  const dark = theme === "system" ? deviceDark : theme === "dark";
  const user = session?.user;

  return (
    <div className="stack">
      <div className="head">
        <div>
          <h1>Settings</h1>
          <p className="sub">How Ripple looks and reads for you. These are kept in this browser, so each person and each device can differ.</p>
        </div>
      </div>

      <section className="card" style={{ maxWidth: 620 }}>
        <div className="card-head"><h2>Appearance</h2></div>
        <div className="setting">
          <div>
            <b>Light or dark</b>
            <p className="small muted">{theme === "system" ? `Following your device, which is ${deviceDark ? "dark" : "light"} right now. Flip the switch to choose yourself.` : "Chosen by you."}</p>
          </div>
          <Flip left="Light" right="Dark" isRight={dark} onFlip={() => setTheme(dark ? "light" : "dark")} label="Appearance" />
        </div>
        <div className="setting">
          <div>
            <b>Follow my device</b>
            <p className="small muted">Switches between light and dark when your computer or phone does.</p>
          </div>
          <button type="button" className={`btn sm ${theme === "system" ? "primary" : ""}`} aria-pressed={theme === "system"} onClick={() => setTheme(theme === "system" ? (deviceDark ? "dark" : "light") : "system")}>{theme === "system" ? "Following device" : "Follow device"}</button>
        </div>
      </section>

      <section className="card" style={{ maxWidth: 620 }}>
        <div className="card-head"><h2>Language</h2></div>
        <div className="setting">
          <div>
            <b>Show Ripple in</b>
            <p className="small muted">Changes the interface for you, in this browser. Crest also answers in this language. Your captions, posts and replies are not translated.</p>
          </div>
          <select value={lang} onChange={(e) => setLanguage(e.target.value)} aria-label="Language" data-no-translate style={{ width: 180, flex: "none" }}>
            {LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
      </section>

      <NotificationSettings />

      <section className="card" style={{ maxWidth: 620 }}>
        <div className="card-head"><h2>Time</h2></div>
        <div className="setting">
          <div>
            <b>Clock</b>
            <p className="small muted">Used everywhere a time is shown, including the calendar, Insights and Replies. Right now: <span suppressHydrationWarning>{fmtStamp(new Date().toISOString(), h24)}</span>.</p>
          </div>
          <Flip left="12-hour" right="24-hour" isRight={h24} onFlip={() => setH24(!h24)} label="Clock" />
        </div>
      </section>

      <section className="card" style={{ maxWidth: 620 }}>
        <div className="card-head"><h2>Are you sure?</h2></div>
        <div className="setting">
          <div>
            <b>Ask before removing things</b>
            <p className="small muted">When you remove, delete or disconnect something, Ripple asks "are you sure?" with Yes and No. Switch to Just do it and those buttons act straight away. Sending, posting, publishing, team changes and the risk warnings always ask. Kept in this browser.</p>
          </div>
          <Flip left="Ask first" right="Just do it" isRight={!confirms} onFlip={() => setConfirms(!confirms)} label="Before removing things" />
        </div>
      </section>

      <section className="card" style={{ maxWidth: 620 }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><b>Getting started guide</b><p className="small muted">The step-by-step guide on the Crest page. It hides itself once everything is set up.</p></div>
          <button className="btn sm" onClick={async () => { await api("onboarding", { method: "PUT", body: { hidden: false } }); window.location.href = "/"; }}>Show it again</button>
        </div>
      </section>

      <UsageCard />

      {user && !user.guest && (
        <section className="card" style={{ maxWidth: 620 }}>
          <div className="card-head"><h2>Sign-in security</h2><span className={`tag ${user.twoFactor?.on ? "good" : "warn"}`}>{user.twoFactor?.on ? "Two-step sign-in on" : "Two-step sign-in off"}</span></div>
          <TwoStep session={session} reload={reloadSession} />
        </section>
      )}

      {status && (
        <section className="card" style={{ maxWidth: 620 }}>
          <div className="card-head"><h2>What's connected</h2><Link className="btn sm" href="/connections">Manage</Link></div>
          <div className="stack" style={{ gap: 8 }}>
            <div className="row" style={{ justifyContent: "space-between" }}><span>AI model</span><span className={`tag ${status.llm ? "good" : ""}`}>{status.llm ? status.brain : "not connected"}</span></div>
            {status.platforms.map((p: any) => <div key={p.id} className="row" style={{ justifyContent: "space-between" }}><span>{p.name}</span><span className={`tag ${p.ready ? "good" : ""}`}>{p.ready ? "connected" : "not connected"}</span></div>)}
            <div className="row" style={{ justifyContent: "space-between" }}><span>Video, picture and music tools</span><span className={`tag ${status.tools.length ? "good" : ""}`}>{status.tools.length ? status.tools.map((t: any) => t.name).join(", ") : "not connected"}</span></div>
          </div>
        </section>
      )}

      {user && !user.guest && (
        <section className="card" style={{ maxWidth: 620 }}>
          <div className="card-head"><h2>Account</h2><Link className="btn sm" href="/account">Open</Link></div>
          <p className="small muted">{user.email}. Change your email or password there.</p>
        </section>
      )}
    </div>
  );
}
