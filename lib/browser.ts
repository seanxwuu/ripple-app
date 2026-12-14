import crypto from "node:crypto";
import * as store from "./store";
import { currentWorkspace } from "./session";

// Posting through the person's own browser. TikTok and YouTube keep posts
// from an unaudited app private, so for those two a post can instead be
// handed to the Ripple browser extension, which uploads it on the platform's
// own upload page in a tab where the person is signed in. The server only
// keeps the queue; the extension asks for the next job, fetches the video,
// and reports back. Each workspace has its own pairing key.

export const BROWSER_CHANNELS = ["tiktok", "instagram", "youtube", "facebook", "x"] as const;
export type BrowserChannel = (typeof BROWSER_CHANNELS)[number];
export type BrowserSettings = { key: string; channels: Record<BrowserChannel, boolean>; /** Press the platform's Post button, rather than stopping for the person to press it. */ auto: boolean; seenAt?: string };
export type BrowserJob = { id: string; postId: string; channel: BrowserChannel; title: string; text: string; privacy: string; /** Missing for a post of words alone, which only X takes. */ mediaId?: string; aiMade: boolean; createdAt: string; takenAt?: string };

const isBrowserChannel = (c: string): c is BrowserChannel => (BROWSER_CHANNELS as readonly string[]).includes(c);
const read = () => store.read<Partial<BrowserSettings>>("browser-posting", {});

export function browserSettings(): BrowserSettings {
  const s = read();
  return { key: s.key ?? "", channels: Object.fromEntries(BROWSER_CHANNELS.map((c) => [c, Boolean(s.channels?.[c])])) as Record<BrowserChannel, boolean>, auto: s.auto !== false, seenAt: s.seenAt };
}
/** The code the extension is paired with: which workspace, and the secret that proves it. */
export const pairingKey = () => (browserSettings().key ? `${currentWorkspace()}.${browserSettings().key}` : "");
export function newBrowserKey() {
  store.write("browser-posting", { ...read(), key: crypto.randomBytes(24).toString("hex"), seenAt: undefined });
  return pairingKey();
}
export function saveBrowserSettings(input: Record<string, any>) {
  const before = browserSettings();
  const channels = Object.fromEntries(BROWSER_CHANNELS.map((c) => [c, typeof input.channels?.[c] === "boolean" ? input.channels[c] : before.channels[c]])) as Record<BrowserChannel, boolean>;
  const next = { ...read(), channels, auto: typeof input.auto === "boolean" ? input.auto : before.auto };
  if (!before.key && Object.values(channels).some(Boolean)) next.key = crypto.randomBytes(24).toString("hex");
  store.write("browser-posting", next);
  return browserSettings();
}
/** Whether posts to this platform go out through the browser extension. */
export const viaBrowser = (channel: string) => isBrowserChannel(channel) && browserSettings().channels[channel] && Boolean(browserSettings().key);

/** Splits a pairing key into its workspace and secret. The caller checks the secret inside that workspace. */
export function splitKey(key: string): { workspace: string; secret: string } | null {
  const at = key.lastIndexOf(".");
  return at > 0 && key.length - at > 20 ? { workspace: key.slice(0, at), secret: key.slice(at + 1) } : null;
}
export function keyMatches(secret: string) {
  const mine = browserSettings().key;
  return Boolean(mine) && mine.length === secret.length && crypto.timingSafeEqual(Buffer.from(mine), Buffer.from(secret));
}

const jobs = () => store.read<BrowserJob[]>("browser-jobs", []);
const RETAKE_AFTER = 20 * 60_000; // a job the browser took and never answered is offered again

export const listBrowserJobs = () => jobs();
export function queueBrowserJob(job: Omit<BrowserJob, "id" | "createdAt">) {
  const all = jobs();
  const waiting = all.find((j) => j.postId === job.postId && j.channel === job.channel);
  if (waiting) return waiting;
  const made: BrowserJob = { ...job, id: store.id("bjob"), createdAt: new Date().toISOString() };
  store.write("browser-jobs", [...all, made]);
  return made;
}
/** The oldest job the browser has not started, marked as taken. Also notes that the extension is alive. */
export function nextBrowserJob(): BrowserJob | null {
  store.write("browser-posting", { ...read(), seenAt: new Date().toISOString() });
  const all = jobs();
  const job = all.find((j) => !j.takenAt || Date.now() - Date.parse(j.takenAt) > RETAKE_AFTER);
  if (!job) return null;
  job.takenAt = new Date().toISOString();
  store.write("browser-jobs", all);
  return job;
}
export const getBrowserJob = (id: string) => jobs().find((j) => j.id === id) ?? null;
export function removeBrowserJob(id: string) {
  store.write("browser-jobs", jobs().filter((j) => j.id !== id));
}
export function removeBrowserJobsFor(postId: string) {
  store.write("browser-jobs", jobs().filter((j) => j.postId !== postId));
}
