"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, fmtStamp, use24h } from "@/components/client";

// Everything Ripple told you about, newest first. Opening the page marks it
// all as read, which clears the red dot on the bell.

export default function NotificationsPage() {
  const [data, setData] = useState<any>(null);
  const [h24] = use24h();
  const load = async () => {
    const out = await api("notifications").catch(() => null);
    if (!out) return;
    setData(out);
    if (out.unread) {
      await api("notifications", { method: "POST" }).catch(() => {});
      window.dispatchEvent(new Event("notifications-read"));
    }
  };
  useEffect(() => {
    load();
    const timer = setInterval(load, 45_000);
    return () => clearInterval(timer);
  }, []);
  const clear = async () => {
    await api("notifications", { method: "DELETE" }).catch(() => {});
    setData({ ...data, items: [], unread: 0 });
    window.dispatchEvent(new Event("notifications-read"));
  };
  const items: any[] = data?.items ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Notifications</h1>
          <p className="sub">Replies, messages sent for you, things waiting for your review and anything that failed. Choose what shows up here in <Link href="/settings">Settings</Link>.</p>
        </div>
      </div>
      <section className="card">
        <div className="card-head">
          <h2>Log</h2>
          <div className="row" style={{ flex: "none" }}>
            <span className="small muted">{items.length ? `${items.length} notification${items.length > 1 ? "s" : ""}` : ""}</span>
            {items.length > 0 && <button type="button" className="btn sm" onClick={clear}>Clear</button>}
          </div>
        </div>
        {data && data.settings && !data.settings.inApp && <div className="note" style={{ marginBottom: 10 }}>Notifications in Ripple are switched off, so nothing new is added here. Turn them on in <Link href="/settings">Settings</Link>.</div>}
        {data && items.length === 0 && <div className="empty"><p>Nothing yet.</p></div>}
        <div className="notif-log">
          {items.map((n) => (
            <Link key={n.id} href={n.href || "/notifications"} className={`notif ${n.read ? "" : "new"}`}>
              <span className="notif-dot" aria-hidden />
              <span className="notif-text"><b>{n.title}</b><span>{n.body}</span></span>
              <span className="small muted notif-when">{fmtStamp(n.at, h24)}</span>
            </Link>
          ))}
        </div>
      </section>
    </>
  );
}
