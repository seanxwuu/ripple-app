import { z } from "zod";
import { getBrowserJob, queueBrowserJob, removeBrowserJob, removeBrowserJobsFor, viaBrowser, type BrowserChannel } from "./browser";
import * as store from "./store";
import { CHANNELS, CHANNEL_NAMES, channelBlocker, canPost, LIMITS, publish, xLength, YOUTUBE_TITLE, type Channel, type PostMedia } from "./social";
import { getMedia, publicMediaPath, readMedia } from "./media";
import { siteUrl } from "./mailer";
import { brandBrief, cleanHashtags, getBrand, getProfiles } from "./brand";
import { hasLLM, structured } from "./llm";
import { PUBLIC_DEMO, withWorkspace } from "./session";
import { audit, workspaceIds } from "./auth";
import { meter, noteConnection } from "./usage";
import { notify } from "./notify";

// A post is one video (or picture, or just words) with a caption written for
// each platform, sent to all of them at once: now, at a set time, or held as
// a draft until someone approves it.
export type PostResult = { ok: boolean; url?: string; /** The platform's own id for the post, used to ask for its numbers and comments later. */ id?: string; error?: string; note?: string; at: string; /** Handed to the browser extension and not answered yet. */ pending?: boolean };
export type PostStatus = "draft" | "scheduled" | "posting" | "posted" | "partial" | "failed" | "missed";
export type Post = {
  id: string;
  /** The caption, used on every platform that has no version of its own. */
  text: string;
  /** A caption written for one platform. */
  texts: Partial<Record<Channel, string>>;
  /** YouTube's title. */
  title?: string;
  mediaId?: string;
  channels: Channel[];
  status: PostStatus;
  scheduledAt?: string;
  /** Why this time was chosen, when Ripple picked it. */
  slotReason?: string;
  createdAt: string;
  createdBy: string;
  /** Who made it: a person on the Posts page, Crest in a chat, or a pipeline run. */
  source: "manual" | "crest" | "pipeline";
  results: Partial<Record<Channel, PostResult>>;
};

const MISSED_AFTER = 6 * 3600_000; // a post this late is not sent: stale is worse than none

export const listPosts = () => store.read<Post[]>("posts", []);
export const getPost = (id: string) => listPosts().find((p) => p.id === id) ?? null;
const savePosts = (posts: Post[]) => store.write("posts", posts.slice(0, 1000));
export const captionFor = (post: Pick<Post, "text" | "texts">, channel: Channel) => (post.texts?.[channel]?.trim() || post.text.trim());
export const hashtagsIn = (text: string) => [...new Set([...text.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => `#${m[1].toLowerCase()}`))];

function mark(postId: string, patch: (post: Post) => void) {
  const posts = listPosts();
  const post = posts.find((p) => p.id === postId);
  if (post) patch(post);
  savePosts(posts);
  return post;
}

/** Checks a post against what each platform takes. `strict` is off for drafts, which may still be missing things. */
function validate(input: Record<string, unknown>, strict: boolean) {
  const text = String(input.text ?? "").trim();
  const rawTexts = (input.texts && typeof input.texts === "object" ? input.texts : {}) as Record<string, unknown>;
  const channels = CHANNELS.filter((c) => Array.isArray(input.channels) && input.channels.includes(c));
  const texts = Object.fromEntries(channels.map((c) => [c, String(rawTexts[c] ?? "").trim()]).filter(([, v]) => v)) as Partial<Record<Channel, string>>;
  const title = String(input.title ?? "").trim().slice(0, YOUTUBE_TITLE) || undefined;
  const mediaId = typeof input.mediaId === "string" && input.mediaId ? input.mediaId : undefined;
  const item = mediaId ? getMedia(mediaId) : null;
  if (mediaId && !item) throw new Error("That file is no longer in the library. Pick another.");
  if (item?.kind === "audio") throw new Error("A post needs a video or picture, not a sound file. Put the track under a video in the Studio first.");
  const fields = { text, texts, title, channels, ...(mediaId ? { mediaId } : {}) };
  if (!channels.length) throw new Error("Pick at least one platform to post to.");
  for (const channel of channels) {
    const caption = texts[channel] || text;
    const name = CHANNEL_NAMES[channel];
    if (channel === "x" ? xLength(caption) > LIMITS.x : [...caption].length > LIMITS[channel]) throw new Error(`The ${name} caption is over ${LIMITS[channel].toLocaleString("en-US")} characters. Shorten it${channel === "x" ? ", or write a shorter version for X" : ""}.`);
    if (!strict) continue;
    if (!canPost(channel)) throw new Error(`${name} is not ready. ${channelBlocker(channel)}`);
    if (viaBrowser(channel)) {
      // Through the browser: X takes anything, the rest are video platforms there.
      if (channel !== "x" && item?.kind !== "video") throw new Error(`${name} needs a video to post through the browser. Attach one, or untick ${name}.`);
      if (!caption && !item) throw new Error(`Write a caption for ${name}.`);
      continue;
    }
    if ((channel === "youtube" || channel === "tiktok") && item?.kind !== "video") throw new Error(`${name} needs a video. Attach one, or untick ${name}.`);
    if (channel === "instagram" && !item) throw new Error("Instagram needs a video or picture. Attach one, or untick Instagram.");
    if (channel === "instagram" && item?.kind === "image" && item.type !== "image/jpeg") throw new Error("Instagram only takes JPEG pictures. Pick a JPEG, or untick Instagram.");
    if ((channel === "instagram" || channel === "facebook") && item && !siteUrl()) throw new Error("Facebook and Instagram fetch the file from this hub's public address, which is not set yet. Set the site address under Admin.");
    if (channel === "x" && item?.kind === "image" && item.size > 5 * 1024 * 1024) throw new Error("X takes pictures up to 5 MB. Pick a smaller one, or untick X.");
    if (!caption && !item) throw new Error(`Write a caption for ${name}.`);
  }
  return fields;
}

// ---------- Sending ----------

const g = globalThis as unknown as { __hubPostTimer?: NodeJS.Timeout; __hubPostBusy?: boolean; __hubSending?: Set<string> };
const sending = (g.__hubSending ??= new Set());
const BROWSER_WAIT = 24 * 60 * 60_000;

/** Works out a post's status from its results. It stays "posting" while a platform is still waiting on the browser. */
function settle(p: Post) {
  if (p.channels.some((c) => p.results[c]?.pending)) return void (p.status = "posting");
  const ok = p.channels.filter((c) => p.results[c]?.ok).length;
  p.status = ok === p.channels.length ? "posted" : ok ? "partial" : "failed";
}

/** What the browser extension reports for one platform of one post. */
export async function finishBrowserJob(jobId: string, outcome: { ok: boolean; url?: string; id?: string; error?: string }) {
  const job = getBrowserJob(jobId);
  if (!job) return null;
  removeBrowserJob(jobId);
  const result: PostResult = outcome.ok
    ? { ok: true, url: outcome.url?.slice(0, 400) || undefined, id: outcome.id?.slice(0, 120) || undefined, note: "Posted through your browser.", at: new Date().toISOString() }
    : { ok: false, error: (outcome.error || "The browser could not finish the upload.").slice(0, 500), at: new Date().toISOString() };
  if (outcome.ok) meter("send", CHANNEL_NAMES[job.channel]);
  const done = mark(job.postId, (p) => { if (p.results[job.channel]?.pending) { p.results[job.channel] = result; settle(p); } });
  if (done && done.status !== "posting") {
    const failed = done.channels.filter((c) => !done.results[c]?.ok);
    const line = captionFor(done, done.channels[0]).slice(0, 120) || "Untitled post";
    if (failed.length) await notify({ kind: "failure", title: `A post did not reach ${failed.map((c) => CHANNEL_NAMES[c]).join(", ")}`, body: `${line}\n${done.results[failed[0]]?.error ?? ""}`, href: "/posts" });
    else await notify({ kind: "posted", title: `Posted to ${done.channels.map((c) => CHANNEL_NAMES[c]).join(", ")}`, body: line, href: "/posts" });
  }
  return done ?? null;
}

/** Sends a post to every platform it has not reached yet, all at the same time. */
async function send(postId: string) {
  if (sending.has(postId)) return getPost(postId);
  sending.add(postId);
  try {
    const post = mark(postId, (p) => void (p.status = "posting"));
    if (!post) return null;
    const file = post.mediaId ? readMedia(post.mediaId) : null;
    const media: PostMedia | undefined = file && file.item.kind !== "audio" ? { kind: file.item.kind, type: file.item.type, bytes: file.bytes, seconds: file.item.seconds, publicUrl: siteUrl() ? `${siteUrl()}${publicMediaPath(file.item.id, 180)}` : undefined } : undefined;
    const profiles = getProfiles();
    await Promise.all(post.channels.map(async (channel) => {
      if (post.results[channel]?.ok) return; // never post the same thing twice on a retry
      if (viaBrowser(channel)) {
        // This platform goes out through the person's browser: queue it and wait for the extension to report back.
        if (post.results[channel]?.pending) return;
        // X takes words alone, a picture or a video; the others are video platforms here.
        const fits = channel === "x" ? !post.mediaId || Boolean(file) : Boolean(post.mediaId) && file?.item.kind === "video";
        const waits: PostResult = !fits
          ? { ok: false, error: post.mediaId && !file ? "The attached file was deleted from the library before this post went out." : `${CHANNEL_NAMES[channel]} needs a video to post through the browser.`, at: new Date().toISOString() }
          : { ok: false, pending: true, note: "Waiting for the Ripple extension in your browser. Keep that browser open and signed in.", at: new Date().toISOString() };
        if (waits.pending) queueBrowserJob({ postId, channel: channel as BrowserChannel, title: post.title || captionFor(post, channel).split("\n")[0].slice(0, YOUTUBE_TITLE), text: captionFor(post, channel), privacy: profiles[channel].privacy, mediaId: post.mediaId, aiMade: file?.item.source === "generated" });
        mark(postId, (p) => void (p.results[channel] = waits));
        return;
      }
      const connection = channel === "facebook" || channel === "instagram" ? "meta" : channel;
      let result: PostResult;
      try {
        if (post.mediaId && !media) throw new Error("The attached file was deleted from the library before this post went out.");
        const out = await publish(channel, { text: captionFor(post, channel), title: post.title, media, privacy: profiles[channel].privacy, aiMade: file?.item.source === "generated" });
        result = { ok: true, url: out.url, id: out.id || undefined, note: out.note, at: new Date().toISOString() };
        meter("send", CHANNEL_NAMES[channel]);
        noteConnection(connection, true);
      } catch (error) {
        result = { ok: false, error: error instanceof Error ? error.message : String(error), at: new Date().toISOString() };
        noteConnection(connection, false, result.error);
      }
      mark(postId, (p) => void (p.results[channel] = result));
    }));
    const done = mark(postId, settle);
    if (done && done.status !== "posting") {
      const failed = done.channels.filter((c) => !done.results[c]?.ok);
      const line = captionFor(done, done.channels[0]).slice(0, 120) || "Untitled post";
      if (failed.length) await notify({ kind: "failure", title: `A post did not reach ${failed.map((c) => CHANNEL_NAMES[c]).join(", ")}`, body: `${line}\n${done.results[failed[0]]?.error ?? ""}`, href: "/posts" });
      else if (done.source !== "manual" || done.scheduledAt) await notify({ kind: "posted", title: `Posted to ${done.channels.map((c) => CHANNEL_NAMES[c]).join(", ")}`, body: line, href: "/posts" });
    }
    return done ?? null;
  } finally {
    sending.delete(postId);
  }
}

/** Starts sending without holding the request open: a video upload can take minutes. */
function sendSoon(postId: string) {
  mark(postId, (p) => void (p.status = "posting"));
  void send(postId).catch((error) => console.error("post send:", error));
}

export type Who = { email: string; workspaceId: string } | null;

function when(input: unknown) {
  if (!input) return null;
  const at = new Date(String(input));
  if (Number.isNaN(at.getTime())) throw new Error("That date and time is not valid.");
  if (at.getTime() < Date.now() + 60_000) throw new Error("Pick a time at least a couple of minutes from now, or post now.");
  return at;
}

/**
 * Makes a post. `mode` says what happens next: "now" sends it, "schedule" holds it for
 * `scheduledAt`, and "draft" keeps it for someone to look at and approve.
 */
export function createPost(input: Record<string, unknown>, who: Who, source: Post["source"] = "manual") {
  if (PUBLIC_DEMO) throw new Error("Posting is switched off in the public demo.");
  const mode = input.mode === "draft" ? "draft" : input.scheduledAt || input.mode === "schedule" ? "schedule" : "now";
  const fields = validate(input, mode !== "draft");
  const at = mode === "schedule" ? when(input.scheduledAt) : mode === "draft" && input.scheduledAt ? new Date(String(input.scheduledAt)) : null;
  if (mode === "schedule" && !at) throw new Error("Pick a date and time to schedule for.");
  const post: Post = { id: store.id("post"), ...fields, status: mode === "draft" ? "draft" : "scheduled", scheduledAt: at && !Number.isNaN(at.getTime()) ? at.toISOString() : undefined, slotReason: typeof input.slotReason === "string" ? input.slotReason.slice(0, 200) : undefined, createdAt: new Date().toISOString(), createdBy: who?.email ?? "", source, results: {} };
  savePosts([post, ...listPosts()]);
  if (who) audit(who, mode === "draft" ? "post drafted" : mode === "schedule" ? "post scheduled" : "post published", `${post.channels.join(" + ")}: ${captionFor(post, post.channels[0]).slice(0, 80)}`);
  if (mode === "now") sendSoon(post.id);
  return getPost(post.id)!;
}

/** Changes a post that has not gone out yet. */
export function updatePost(postId: string, input: Record<string, unknown>, who: Who) {
  const before = getPost(postId);
  if (!before) throw new Error("That post no longer exists.");
  if (before.status !== "draft" && before.status !== "scheduled") throw new Error("Only a draft or a scheduled post can be changed.");
  const merged = { text: before.text, texts: before.texts, title: before.title, channels: before.channels, mediaId: before.mediaId, ...input };
  const fields = validate(merged, before.status === "scheduled");
  const at = input.scheduledAt === undefined ? undefined : input.scheduledAt ? when(input.scheduledAt) : null;
  if (before.status === "scheduled" && at === null) throw new Error("A scheduled post needs a time. Move it back to drafts to take the time off.");
  mark(postId, (p) => {
    Object.assign(p, { mediaId: undefined }, fields);
    if (at !== undefined) { p.scheduledAt = at?.toISOString(); p.slotReason = typeof input.slotReason === "string" ? input.slotReason.slice(0, 200) : undefined; }
  });
  if (who) audit(who, "post edited", postId);
  return getPost(postId)!;
}

/** Approves a draft: it goes out now, or at the time given (or the time already on it). */
export function approvePost(postId: string, input: Record<string, unknown>, who: Who) {
  if (PUBLIC_DEMO) throw new Error("Posting is switched off in the public demo.");
  const post = getPost(postId);
  if (!post || post.status !== "draft") throw new Error("Only a draft can be approved.");
  validate({ ...post }, true);
  const at = input.now ? null : when(input.scheduledAt ?? (post.scheduledAt && Date.parse(post.scheduledAt) > Date.now() + 60_000 ? post.scheduledAt : null));
  if (who) audit(who, at ? "post scheduled" : "post published", `${post.channels.join(" + ")}: ${captionFor(post, post.channels[0]).slice(0, 80)}`);
  if (at) mark(postId, (p) => { p.status = "scheduled"; p.scheduledAt = at.toISOString(); if (input.scheduledAt) p.slotReason = typeof input.slotReason === "string" ? input.slotReason.slice(0, 200) : undefined; });
  else { mark(postId, (p) => { p.scheduledAt = undefined; p.slotReason = undefined; }); sendSoon(postId); }
  return getPost(postId)!;
}

/** Takes a scheduled post back to drafts, so it will not go out on its own. */
export function unschedulePost(postId: string) {
  const post = getPost(postId);
  if (!post || post.status !== "scheduled") throw new Error("Only a scheduled post can be moved back to drafts.");
  return mark(postId, (p) => void (p.status = "draft"))!;
}

export function deletePost(postId: string) {
  const post = getPost(postId);
  if (post?.status === "posting" && sending.has(postId)) throw new Error("That post is being sent right now.");
  removeBrowserJobsFor(postId);
  savePosts(listPosts().filter((p) => p.id !== postId));
}

/** Clears the failed and missed posts from the list. Sent ones stay, since Insights learns from them. */
export function clearFinishedPosts() {
  const posts = listPosts();
  const kept = posts.filter((p) => p.status !== "failed" && p.status !== "missed");
  savePosts(kept);
  return { removed: posts.length - kept.length };
}

export function retryPost(postId: string) {
  if (PUBLIC_DEMO) throw new Error("Posting is switched off in the public demo.");
  const post = getPost(postId);
  if (!post || !["failed", "partial", "missed"].includes(post.status)) throw new Error("Only a post that failed can be retried.");
  validate({ ...post, channels: post.channels.filter((c) => !post.results[c]?.ok) }, true);
  sendSoon(postId);
  return getPost(postId)!;
}

// ---------- Scheduler ----------
// Runs in the server process: every 30 seconds, in each workspace, send what
// is due. Requires an always-on server, which is how the hub is hosted.

async function tick() {
  if (g.__hubPostBusy) return;
  g.__hubPostBusy = true;
  try {
    for (const workspace of workspaceIds()) {
      await withWorkspace(workspace, async () => {
        const now = Date.now();
        for (const post of listPosts()) {
          if (post.status === "posting" && !sending.has(post.id) && post.channels.some((c) => post.results[c]?.pending)) {
            // Waiting on the browser. Give up after a day, so a closed laptop does not post last week's video.
            if (post.channels.some((c) => !post.results[c])) mark(post.id, (p) => { for (const c of p.channels) p.results[c] ??= { ok: false, error: "The server restarted while this was going out. Check the platform before retrying, so it does not go out twice.", at: new Date().toISOString() }; });
            const stale = post.channels.filter((c) => post.results[c]?.pending && now - Date.parse(post.results[c]!.at) > BROWSER_WAIT);
            if (stale.length) {
              removeBrowserJobsFor(post.id);
              mark(post.id, (p) => { for (const c of p.channels) if (p.results[c]?.pending) p.results[c] = { ok: false, error: "The Ripple extension never picked this up. Open the browser it is installed in, check it is paired, and retry.", at: new Date().toISOString() }; settle(p); });
            }
          } else if (post.status === "posting" && !sending.has(post.id)) {
            // The server stopped while this was going out. It is not sent again on its own: it may have arrived.
            mark(post.id, (p) => {
              for (const c of p.channels) p.results[c] ??= { ok: false, error: "The server restarted while this was going out. Check the platform before retrying, so it does not go out twice.", at: new Date().toISOString() };
              const ok = p.channels.filter((c) => p.results[c]?.ok).length;
              p.status = ok === p.channels.length ? "posted" : ok ? "partial" : "failed";
            });
          } else if (post.status === "scheduled" && post.scheduledAt && Date.parse(post.scheduledAt) <= now) {
            if (now - Date.parse(post.scheduledAt) > MISSED_AFTER) mark(post.id, (p) => void (p.status = "missed"));
            else sendSoon(post.id);
          }
        }
      });
    }
  } catch (error) {
    console.error("post scheduler:", error);
  } finally {
    g.__hubPostBusy = false;
  }
}

export function ensureScheduler() {
  if (PUBLIC_DEMO || g.__hubPostTimer) return;
  g.__hubPostTimer = setInterval(tick, 30_000);
  g.__hubPostTimer.unref?.();
}

// ---------- Writing captions with the model ----------

const RULES: Record<Channel, string> = {
  tiktok: "TikTok: one or two short lines that hook in the first five words, spoken like a person, then the hashtags. Under 300 characters before hashtags.",
  instagram: "Instagram Reels: a first line that works on its own (the rest is hidden behind 'more'), a line or two of substance, a light call to action, then the hashtags on their own line. Links can't be tapped, so say 'link in bio' if a link matters.",
  youtube: "YouTube Shorts: this is the description. Two or three plain sentences saying what the video is, with the words people would search for, then the hashtags.",
  facebook: "Facebook: one or two conversational sentences, a question if it fits, few hashtags.",
  x: "X: under 250 characters in total including hashtags, one idea, punchy.",
};

/** Puts a platform's standing hashtags on, keeps what the model added within the profile's limit, and drops repeats. */
function finishCaption(channel: Channel, raw: string) {
  const profile = getProfiles()[channel];
  const standing = profile.hashtags.split(/\s+/).filter(Boolean);
  const body = raw.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ").replace(/[ \t]+/g, " ").replace(/\s+\n/g, "\n").trim();
  const added = hashtagsInOrder(raw).filter((t) => !standing.some((s) => s.toLowerCase() === t.toLowerCase())).slice(0, profile.maxHashtags);
  let tags = cleanHashtags([...added, ...standing].join(" ")).split(" ").filter(Boolean);
  const build = () => [body, tags.join(" ")].filter(Boolean).join(channel === "x" ? " " : "\n\n");
  const over = (text: string) => (channel === "x" ? xLength(text) > LIMITS.x : [...text].length > LIMITS[channel]);
  while (tags.length && over(build())) tags = tags.slice(0, -1);
  const out = build();
  return over(out) ? [...out].slice(0, LIMITS[channel] - 1).join("").trimEnd() + "…" : out;
}
const hashtagsInOrder = (text: string) => [...new Set([...text.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => `#${m[1]}`))];

const Draft = z.object({ title: z.string(), tiktok: z.string(), instagram: z.string(), youtube: z.string(), facebook: z.string(), x: z.string() });
export type Captions = { title: string; text: string; texts: Partial<Record<Channel, string>> };

/** Writes a caption for each platform from one brief, in the brand's voice, using what Insights has learned. */
export async function draftPost(input: { brief?: string; channels?: unknown; mediaId?: string }): Promise<Captions> {
  const brief = String(input.brief ?? "").trim();
  const item = input.mediaId ? getMedia(String(input.mediaId)) : null;
  if (!brief && !item?.prompt) throw new Error("Say what the post is about.");
  if (!hasLLM()) throw new Error("Connect a model in Connections to write captions.");
  const channels = CHANNELS.filter((c) => !Array.isArray(input.channels) || !input.channels.length || input.channels.includes(c));
  const profiles = getProfiles();
  const learned = store.read<{ text?: string } | null>("learnings", null)?.text;
  const out = await structured({
    schema: Draft,
    effort: "medium",
    system:
      `You write the captions for one short video that is going out on several platforms at once${getBrand().name ? ` for ${getBrand().name}` : ""}.\n\n${brandBrief()}\n\n` +
      `Write a caption for each platform, each in that platform's own manner:\n${channels.map((c) => `- ${RULES[c]}${profiles[c].style ? ` This brand on ${CHANNEL_NAMES[c]}: ${profiles[c].style}` : ""} Add up to ${profiles[c].maxHashtags} hashtags that people search for on this topic${profiles[c].hashtags ? ` (these are added for you, so leave them out: ${profiles[c].hashtags})` : ""}.`).join("\n")}\n` +
      `- title: a YouTube title under 70 characters that says what the video is and makes someone want to watch. No hashtags, no all-caps.\n` +
      `For a platform that is not listed, return an empty string.\n\n` +
      (learned ? `What this channel's own numbers say works (follow it where it applies):\n${learned}\n\n` : "") +
      `Use only what the brief says: no invented numbers, names, offers or claims. Write like a person, not an advert. No emoji unless the brand's voice calls for them.`,
    user: [brief && `Brief: ${brief}`, item?.prompt && `The video was made from this prompt: ${item.prompt}`, item?.seconds && `Length: ${Math.round(item.seconds)} seconds`].filter(Boolean).join("\n"),
  });
  const texts = Object.fromEntries(channels.map((c) => [c, finishCaption(c, out[c] || out.instagram || out.tiktok || brief)])) as Partial<Record<Channel, string>>;
  return { title: out.title.replace(/#\S+/g, "").trim().slice(0, YOUTUBE_TITLE), text: texts.instagram ?? texts.tiktok ?? texts.facebook ?? Object.values(texts)[0] ?? "", texts };
}
