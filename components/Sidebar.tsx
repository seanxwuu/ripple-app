"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { api, keep, useKept, useLoad, type ChatDone } from "./client";
import Mark from "./Mark";
import { ask } from "@/components/ask";

const ICONS: Record<string, string> = {
  assistant: "M4 5h16v11H9l-5 4z",
  studio: "M4 6h12v12H4zM16 10l4-2v8l-4-2M8 10l3 2-3 2z",
  posts: "M4 12l16-7-6 16-2-7z",
  insights: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  replies: "M9 14l-4-4 4-4M5 10h9a5 5 0 0 1 5 5v3",
  profiles: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 20a8 8 0 0 1 16 0",
  connections: "M9 7V3M15 7V3M7 7h10v5a5 5 0 0 1-10 0zM12 17v4",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
};

const NAV = [
  { href: "/", id: "assistant", label: "Crest" },
  { href: "/studio", id: "studio", label: "Studio" },
  { href: "/posts", id: "posts", label: "Posts" },
  { href: "/insights", id: "insights", label: "Insights" },
  { href: "/replies", id: "replies", label: "Replies" },
  { href: "/profiles", id: "profiles", label: "Profiles" },
  { href: "/connections", id: "connections", label: "Connections" },
  { href: "/settings", id: "settings", label: "Settings" },
];

export default function Sidebar() {
  const path = usePathname();
  const [status] = useLoad<any>("status", null);
  const [session] = useLoad<any>("auth/state", null);
  const user = session?.user;
  // An admin who opened another workspace goes back to their own from here.
  const goHome = async () => { await api("auth/visit", { method: "POST", body: {} }); window.location.href = "/team"; };
  const signOut = async () => { await api("auth/logout", { method: "POST" }); window.location.href = "/login"; };
  // What needs attention: replies waiting for an answer, and unread notifications.
  const [bell, setBell] = useState<any>(null);
  useEffect(() => {
    const read = () => api("notifications").then(setBell).catch(() => {});
    read();
    const timer = setInterval(read, 45_000);
    window.addEventListener("notifications-read", read);
    return () => { clearInterval(timer); window.removeEventListener("notifications-read", read); };
  }, [path]);
  // On a phone or tablet the sections live in a drawer behind the menu button.
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const [done] = useKept<ChatDone>("crest:done", null);
  const here = NAV.find((n) => n.href === path)?.label ?? (path === "/team" ? "Admin" : path === "/account" ? "Account" : "");
  return (
    <>
    {done && (
      <div className="done-toast" role="status">
        <div><b>Crest finished</b><span className="small muted">{done.text}</span></div>
        <Link className="btn sm primary" href={done.href} onClick={() => keep<ChatDone>("crest:done", null)}>View</Link>
        <button type="button" className="btn sm" aria-label="Dismiss" onClick={() => keep<ChatDone>("crest:done", null)}>×</button>
      </div>
    )}
    <header className="topbar">
      <button type="button" className="menu-btn" aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} aria-controls="sections" onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d={open ? "M6 6l12 12M18 6L6 18" : "M4 7h16M4 12h16M4 17h16"} /></svg>
      </button>
      <Link href="/" className="topbar-brand"><Mark title="Ripple" />ripple</Link>
      {here && <span className="topbar-page">{here}</span>}
    </header>
    {open && <div className="scrim" onClick={() => setOpen(false)} aria-hidden />}
    <nav id="sections" className={`side ${open ? "open" : ""}`} aria-label="Sections">
      <div className="brand"><Mark title="Ripple" />ripple</div>
      {NAV.map((n) => (
        <Link key={n.href} href={n.href} className={`nav ${path === n.href ? "on" : ""}`} aria-current={path === n.href ? "page" : undefined}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={ICONS[n.id]} /></svg>
          {n.label}
          {n.id === "replies" && bell?.replies > 0 && <span className="nav-count">{bell.replies}</span>}
          {n.id === "posts" && bell?.drafts > 0 && <span className="nav-count" title="Drafts waiting for approval">{bell.drafts}</span>}
        </Link>
      ))}
      {(user?.role === "admin" || (user?.role === "owner" && !user?.guest)) && (
        <Link href="/team" className={`nav ${path === "/team" ? "on" : ""}`} aria-current={path === "/team" ? "page" : undefined}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M16 19v-1a4 4 0 0 0-8 0v1M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M20 19v-1a3 3 0 0 0-2-2.8M4 19v-1a3 3 0 0 1 2-2.8" /></svg>
          Admin
        </Link>
      )}
      {user?.trial && <div className="side-demo">Your own trial workspace: nobody else who used the link can see it. It is kept in this browser only, and cleared if left unused. <Link href="/account" style={{ color: "var(--accent-text)", fontWeight: 600 }}>Create an account</Link> to keep it, sign in from anywhere and switch on posting.</div>}
      {user?.role === "admin" && (
        <Link href="/health" className={`nav ${path === "/health" ? "on" : ""}`} aria-current={path === "/health" ? "page" : undefined}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3 12h4l2-6 4 12 2-6h6" /></svg>
          Health
        </Link>
      )}
      {user?.guest && !user?.trial && <div className="side-demo">Demo workspace, opened from a shared link. Anything you connect here uses your own accounts and keys, and stays in this workspace until it is reset or deleted.</div>}
      {status?.publicDemo && <div className="side-demo">Public demo. Nothing is posted or generated here.</div>}
      <Link href="/notifications" className={`nav ${path === "/notifications" ? "on" : ""}`} aria-current={path === "/notifications" ? "page" : undefined}>
        <span className="bell-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4" /></svg>
          {bell?.unread > 0 && <i className="bell-dot" aria-label={`${bell.unread} unread`} />}
        </span>
        Notifications
      </Link>
      {status && (
        <div className="side-foot">
          {user?.visiting && (
            <div className="visit-bar" role="status">
              <span>You are inside <b>{user.workspace?.name}</b> as admin. What you change here changes it for them, and is recorded in their activity.</span>
              <button type="button" className="btn sm" onClick={goHome}>Back to {user.visiting.home}</button>
            </div>
          )}
          {user && (
            <div className="side-user">
              <b>{user.workspace?.name}</b>
              <span>{user.email}</span>
              {user.trial ? <span><Link href="/account" style={{ color: "var(--accent-text)" }}>Create account</Link> · <a href="/login" onClick={async (e) => { e.preventDefault(); if ((await ask("Sign in with an existing account? This browser will lose its link to the trial workspace unless you create an account in it first.", true))) signOut(); }}>Log in</a></span> : user.guest ? <span><button onClick={signOut}>Leave demo</button></span> : <span><Link href="/account" style={{ color: "var(--accent-text)" }}>Account</Link> · <button onClick={signOut}>Sign out</button></span>}
            </div>
          )}
        </div>
      )}
    </nav>
    </>
  );
}
