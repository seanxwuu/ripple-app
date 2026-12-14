"use client";

import { useEffect } from "react";
import { api } from "./client";

// Signs the person out when the last Ripple tab closes. A tab remembers it is
// signed in only for as long as it stays open (sessionStorage). A new tab asks
// the other open tabs whether one of them is signed in; if none answers, the
// earlier tabs were all closed, so the sign-in is ended. "Stay logged in"
// (offered after two-step sign-in) and shared demo links skip this.
const KEY = "ripple-tab";
export const markTabSignedIn = () => { try { sessionStorage.setItem(KEY, "1"); } catch {} };

export default function SessionGuard() {
  useEffect(() => {
    let channel: BroadcastChannel | null = null;
    let cancelled = false;
    const listen = () => {
      if (!channel) return;
      channel.onmessage = (e) => { if (e.data === "anyone?" && sessionStorage.getItem(KEY)) channel!.postMessage("here"); };
    };
    (async () => {
      const state = await api("auth/state").catch(() => null);
      if (cancelled || !state?.auth || !state.user || state.user.guest || state.stay) return;
      try { channel = new BroadcastChannel("ripple-session"); } catch {}
      if (sessionStorage.getItem(KEY)) return listen();
      // No mark in this tab: is another tab still open and signed in?
      const answered = await new Promise<boolean>((resolve) => {
        if (!channel) return resolve(false);
        const timer = setTimeout(() => resolve(false), 500);
        channel.onmessage = (e) => { if (e.data === "here") { clearTimeout(timer); resolve(true); } };
        channel.postMessage("anyone?");
      });
      if (cancelled) return;
      if (answered) {
        markTabSignedIn();
        return listen();
      }
      await api("auth/logout", { method: "POST" }).catch(() => {});
      window.location.href = "/login?closed=1";
    })();
    return () => { cancelled = true; channel?.close(); };
  }, []);
  return null;
}
