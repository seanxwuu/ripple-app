"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import type { Job } from "@/lib/types";
import Mark from "./Mark";

export async function api<T = any>(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    signal: init?.signal,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("auth/") && typeof window !== "undefined") window.location.href = "/login";
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

export function useLoad<T>(path: string | null, fallback: T): [T, () => void] {
  const [value, setValue] = useState<T>(fallback);
  const reload = useCallback(() => {
    if (path) api<T>(path).then(setValue).catch(() => {});
  }, [path]);
  useEffect(reload, [reload]);
  return [value, reload];
}

// State that outlives the page showing it. Work started on one tab keeps
// going when you move to another: whatever it sets lands here, and the page
// picks it back up (still running, or finished) when you come back.
const kept = new Map<string, unknown>();
const keptSubs = new Map<string, Set<(v: any) => void>>();
/** Sets a kept value from anywhere, including after the screen that started the work has been left. */
export function keep<T>(key: string, value: T | ((prev: T) => T)) { setKept(key, value); }
/** Crest finished an answer while the person was somewhere else. */
export type ChatDone = { text: string; href: string; at: number } | null;
function setKept<T>(key: string, next: T | ((prev: T) => T), initial?: T) {
  const prev = (kept.has(key) ? kept.get(key) : initial) as T;
  const value = typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
  kept.set(key, value);
  keptSubs.get(key)?.forEach((f) => f(value));
}
export function useKept<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : initial));
  const first = useRef(initial);
  useEffect(() => {
    const subs = keptSubs.get(key) ?? new Set();
    keptSubs.set(key, subs);
    subs.add(setValue);
    if (kept.has(key)) setValue(kept.get(key) as T);
    return () => { subs.delete(setValue); };
  }, [key]);
  const set = useCallback((next: T | ((prev: T) => T)) => setKept(key, next, first.current), [key]);
  return [value, set];
}

// Polls a background job until it settles, then calls onDone once. The job
// runs on the server either way; this keeps watching it across tab switches
// (and picks it up again after a page reload) so its progress is never lost.
const jobDone = new Map<string, ((job: Job) => void) | undefined>();
const jobWatching = new Set<string>();
export function useJob(onDone?: (job: Job) => void, name = "") {
  const key = `job:${usePathname()}:${name}`;
  const [job, setJob] = useKept<Job | null>(key, null);
  jobDone.set(key, onDone);
  const watch = useCallback((jobId: string) => {
    if (jobWatching.has(jobId)) return;
    jobWatching.add(jobId);
    try { sessionStorage.setItem(key, jobId); } catch {}
    const settle = () => { jobWatching.delete(jobId); try { if (sessionStorage.getItem(key) === jobId) sessionStorage.removeItem(key); } catch {} };
    let misses = 0;
    const tick = async () => {
      try {
        const next = await api<Job>(`jobs/${jobId}`);
        misses = 0;
        setJob(next);
        if (next.status === "running") setTimeout(tick, 700);
        else { settle(); jobDone.get(key)?.(next); }
      } catch {
        // A dropped connection, or the server restarting for an update, is not a lost run: it is picked up
        // again under the same id, so keep asking for a few minutes before giving up.
        if (++misses < 120) { if (misses === 3) setJob((j) => (j && j.status === "running" ? { ...j, stage: "Reconnecting…" } : j)); setTimeout(tick, 2000); return; }
        settle();
        setJob((j) => (j ? { ...j, status: "error", error: "Lost track of this job (the server restarted)." } : j));
      }
    };
    tick();
  }, [key, setJob]);
  useEffect(() => {
    try { const id = sessionStorage.getItem(key); if (id) watch(id); } catch {}
  }, [key, watch]);
  return { job, watch, running: job?.status === "running" };
}

const STAT_LABELS: Record<string, string> = {
  fetched: "fetched from provider",
  cached: "served from cache",
  notFound: "not found",
  contactsFromList: "contacts taken from the list",
  waitingOnClay: "waiting on Clay",
  icpFit: "fit the ICP",
  gatedOut: "skipped as non-ICP",
  scrapesRun: "scrapes run",
  scrapesCached: "scrapes from cache",
  sourceSkipped: "scrapes skipped (source not connected)",
  created: "companies created",
  updated: "companies updated",
  contacts: "contacts upserted",
  errors: "errors",
};

export function JobProgress({ job }: { job: Job | null }) {
  if (!job) return null;
  const pct = job.status === "done" ? 100 : job.total ? Math.round((job.done / job.total) * 100) : 5;
  return (
    <div className="stack" style={{ marginTop: 14 }} aria-live="polite">
      <div className="row small">
        {job.status === "running" && <Mark thinking size={20} />}
        <b>{job.status === "error" ? "Failed" : job.stage}</b>
        {job.status === "running" && job.total > 0 && <span className="muted">{job.done} / {job.total}</span>}
      </div>
      <div className="bar"><i style={{ width: `${pct}%`, background: job.status === "error" ? "var(--bad)" : undefined }} /></div>
      {job.error && <div className="note bad">{job.error}</div>}
      <div className="chips">
        {Object.entries(job.stats).filter(([, v]) => v > 0).map(([k, v]) => (
          <span key={k} className={`tag ${k === "errors" ? "bad" : k.toLowerCase().includes("cache") ? "good" : ""}`}>{v} {STAT_LABELS[k] ?? k}</span>
        ))}
      </div>
      {job.log.length > 0 && <div className="small muted">{job.log.slice(-4).map((l, i) => <div key={i}>{l}</div>)}</div>}
    </div>
  );
}

// 12-hour or 24-hour times across the hub. A personal preference, kept in this browser.
const CLOCK_KEY = "ripple-clock";
export function use24h(): [boolean, (on: boolean) => void] {
  const [h24, setH24] = useState(false);
  useEffect(() => {
    const read = () => { try { setH24(localStorage.getItem(CLOCK_KEY) === "24"); } catch {} };
    read();
    window.addEventListener("ripple-clock", read);
    window.addEventListener("storage", read);
    return () => { window.removeEventListener("ripple-clock", read); window.removeEventListener("storage", read); };
  }, []);
  const set = (on: boolean) => { try { localStorage.setItem(CLOCK_KEY, on ? "24" : "12"); } catch {} setH24(on); window.dispatchEvent(new Event("ripple-clock")); };
  return [h24, set];
}
// Light, dark, or follow the device. A personal preference, kept in this browser.
export type Theme = "light" | "dark" | "system";
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    const read = () => { try { const t = localStorage.getItem("ripple-theme"); setTheme(t === "light" || t === "dark" ? t : "system"); } catch {} };
    read();
    window.addEventListener("ripple-theme", read);
    window.addEventListener("storage", read);
    return () => { window.removeEventListener("ripple-theme", read); window.removeEventListener("storage", read); };
  }, []);
  const set = (next: Theme) => {
    try { localStorage.setItem("ripple-theme", next); } catch {}
    if (next === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", next);
    setTheme(next);
    window.dispatchEvent(new Event("ripple-theme"));
  };
  return [theme, set];
}

/** An hour of the day: "9am" or "09:00". */
export const hourLabel = (hour: number, h24: boolean) => (h24 ? `${String(hour).padStart(2, "0")}:00` : `${hour % 12 || 12}${hour < 12 ? "am" : "pm"}`);
/** A time: "9:43 am" or "09:43". */
export const fmtTime = (iso: string, h24: boolean) => new Date(iso).toLocaleTimeString(undefined, h24 ? { hour: "2-digit", minute: "2-digit", hour12: false } : { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase();
/** A date and time: "Jul 9 | 9:43 am". */
export const fmtStamp = (iso: string, h24: boolean) => `${new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" })} | ${fmtTime(iso, h24)}`;

export function fmtDate(iso?: string) {
  return iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
}

// Renders a message body, turning [anchor](url) into a real hyperlink.
export function MessageBody({ body }: { body: string }) {
  const parts = body.split(/(\[[^\]\n]+\]\(https?:[^)\s]+\))/g);
  return (
    <div className="msg-body">
      {parts.map((part, i) => {
        const link = part.match(/^\[([^\]\n]+)\]\((https?:[^)\s]+)\)$/);
        return link ? <a key={i} href={link[2]} target="_blank" rel="noreferrer" title={link[2]}>{link[1]}</a> : part;
      })}
    </div>
  );
}
