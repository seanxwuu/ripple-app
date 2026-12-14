import { z } from "zod";
import * as store from "./store";
import { CHANNELS, CHANNEL_NAMES, channelReady, postStats, resolveTikTokId, STATS_SOURCE, type Channel, type SocialStats } from "./social";
import { captionFor, hashtagsIn, listPosts, type Post } from "./posts";
import { getBrand } from "./brand";
import { getMedia } from "./media";
import { hasLLM, structured } from "./llm";
import { PUBLIC_DEMO, withWorkspace } from "./session";
import { workspaceIds } from "./auth";

// Insights: each post's numbers, read back from the platforms on a timer, and
// what they add up to. A post is scored against the usual post on the same
// platform (1.0 is typical, 2.0 is twice as good), which is what lets a TikTok
// with 40,000 views and a Facebook video with 900 be compared fairly. From
// those scores come the best and worst posts, the best times to post, which
// hashtags pull their weight, and a short written list of lessons that Crest
// and the caption writer read before making the next post.

type Kept = { at: string; stats?: SocialStats; error?: string };
const statsDoc = () => store.read<Record<string, Kept>>("post-stats", {});
const key = (postId: string, channel: Channel) => `${postId}:${channel}`;

// ---------- Reading the numbers on a timer ----------

/** How often a post's numbers are worth asking for: often while it is new, rarely once it has settled. */
function dueEvery(ageMs: number) {
  const h = 3600_000;
  return ageMs < 48 * h ? h : ageMs < 14 * 24 * h ? 6 * h : ageMs < 90 * 24 * h ? 24 * h : 0;
}

/** Asks the platforms for numbers on the posts that are due. `force` asks for all of the last 90 days. */
export async function refreshStats(force = false) {
  const doc = statsDoc();
  let asked = 0, failed = 0;
  const now = Date.now();
  for (const post of listPosts()) {
    for (const channel of post.channels) {
      const result = post.results[channel];
      if (!result?.ok || !result.id || !channelReady(channel)) continue;
      const every = dueEvery(now - Date.parse(result.at));
      const k = key(post.id, channel);
      if (!every || (!force && doc[k] && now - Date.parse(doc[k].at) < every)) continue;
      if (asked >= 60) break; // the rest wait for the next round, to stay inside the platforms' limits
      asked++;
      try {
        let id = result.id;
        if (channel === "tiktok" && id.startsWith("publish:")) {
          id = await resolveTikTokId(id);
          if (id !== result.id) {
            const posts = listPosts();
            const p = posts.find((x) => x.id === post.id);
            if (p?.results.tiktok) p.results.tiktok.id = id;
            store.write("posts", posts);
          }
        }
        doc[k] = { at: new Date().toISOString(), stats: await postStats(channel, id) };
      } catch (error) {
        failed++;
        doc[k] = { at: new Date().toISOString(), stats: doc[k]?.stats, error: error instanceof Error ? error.message : String(error) };
      }
    }
  }
  if (asked) {
    const live = new Set(listPosts().map((p) => p.id));
    for (const k of Object.keys(doc)) if (!live.has(k.split(":")[0])) delete doc[k];
    store.write("post-stats", doc);
  }
  return { asked, failed };
}

// ---------- Scoring ----------

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};
const engagement = (s: SocialStats) => (s.likes ?? 0) + (s.comments ?? 0) * 2 + (s.shares ?? 0) * 3;
/** One number for how a post did: views where the platform gives them, weighted reactions otherwise. */
const reach = (s: SocialStats) => (s.views != null ? s.views + engagement(s) * 5 : engagement(s) * 20);

export type Scored = {
  postId: string; channel: Channel; at: string; url?: string; caption: string; mediaId?: string;
  stats: SocialStats; /** Against the usual post on this platform: 1 is typical. Null until the platform has three posts to compare. */ index: number | null;
};

function scored(): Scored[] {
  const doc = statsDoc();
  const rows: Scored[] = [];
  for (const post of listPosts()) {
    for (const channel of post.channels) {
      const result = post.results[channel];
      const stats = doc[key(post.id, channel)]?.stats;
      if (!result?.ok || !stats) continue;
      rows.push({ postId: post.id, channel, at: result.at, url: result.url, caption: captionFor(post, channel), mediaId: post.mediaId, stats, index: null });
    }
  }
  for (const channel of CHANNELS) {
    // A post under a day old is still climbing, so it is left out of what "usual" means.
    const settled = rows.filter((r) => r.channel === channel && Date.now() - Date.parse(r.at) > 24 * 3600_000);
    const pool = settled.length >= 3 ? settled : rows.filter((r) => r.channel === channel);
    const usual = median(pool.map((r) => reach(r.stats)));
    if (pool.length < 3 || usual <= 0) continue;
    for (const r of rows) if (r.channel === channel) r.index = Math.round((reach(r.stats) / usual) * 100) / 100;
  }
  return rows;
}

// ---------- When posts do well ----------

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export function localTime(at: number | string, timeZone = getBrand().timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(new Date(at));
  return { day: DAYS.indexOf(parts.find((p) => p.type === "weekday")?.value ?? "Sun"), hour: Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24 };
}
const hourLabel = (h: number) => `${h % 12 || 12}${h < 12 ? "am" : "pm"}`;

// Where to start before there is any history: the commonly recommended windows for short video,
// in the audience's local time. They are shown as starting points, and replaced by the channel's
// own numbers as soon as there are enough posts to say something.
const STARTING: Record<Channel, [number[], number[]]> = {
  tiktok: [[2, 4, 5], [12, 17, 19]],
  instagram: [[1, 3, 5], [11, 13, 19]],
  youtube: [[4, 5, 6], [12, 15, 18]],
  facebook: [[2, 3, 4], [9, 13, 18]],
  x: [[2, 3, 4], [9, 12, 17]],
};
const ENOUGH = 6; // scored posts on a platform before its own history is trusted over the starting points

type Timing = { basis: "history" | "starting"; posts: number; score: (day: number, hour: number) => number };
function timing(channel: Channel, rows = scored()): Timing {
  const mine = rows.filter((r) => r.channel === channel && r.index != null);
  if (mine.length < ENOUGH) {
    const [days, hours] = STARTING[channel];
    return { basis: "starting", posts: mine.length, score: (day, hour) => (days.includes(day) ? 0.4 : 0) + Math.max(0, ...hours.map((h) => 1 - Math.abs(h - hour) / 2)) * 0.6 };
  }
  // Too few posts to fill a week of hours, so the day and the hour are each scored on their own and
  // combined; and each is pulled toward "typical" until it has a few posts behind it.
  const byDay = new Map<number, number[]>(), byHour = new Map<number, number[]>();
  for (const r of mine) {
    const t = localTime(r.at);
    byDay.set(t.day, [...(byDay.get(t.day) ?? []), Math.min(r.index!, 5)]);
    for (const h of [t.hour - 1, t.hour, t.hour + 1]) byHour.set((h + 24) % 24, [...(byHour.get((h + 24) % 24) ?? []), Math.min(r.index!, 5)]);
  }
  const smooth = (list?: number[]) => (list?.length ? (list.reduce((a, b) => a + b, 0) + 2) / (list.length + 2) : 0.8);
  return { basis: "history", posts: mine.length, score: (day, hour) => smooth(byDay.get(day)) * 0.4 + smooth(byHour.get(hour)) * 0.6 };
}

export type Slot = { day: number; dayName: string; hour: number; label: string };
/** The three best weekly slots for a platform, with what they are based on. */
export function bestTimes(channel: Channel, rows = scored()) {
  const t = timing(channel, rows);
  const all: (Slot & { score: number })[] = [];
  for (let day = 0; day < 7; day++) for (let hour = 6; hour <= 23; hour++) all.push({ day, dayName: DAY_NAMES[day], hour, label: `${DAY_NAMES[day]} ${hourLabel(hour)}`, score: t.score(day, hour) });
  all.sort((a, b) => b.score - a.score);
  const picked: typeof all = [];
  for (const slot of all) if (picked.length < 3 && !picked.some((p) => p.day === slot.day && Math.abs(p.hour - slot.hour) < 3)) picked.push(slot);
  return { channel, basis: t.basis, posts: t.posts, need: ENOUGH, slots: picked.map(({ score: _score, ...slot }) => slot) };
}

/**
 * The next good moment to post to these platforms: the best-scoring hour in the coming week that
 * is not on top of something already scheduled. Returns the time and why it was chosen.
 */
export function nextSlot(channels: Channel[], after = Date.now() + 20 * 60_000) {
  const rows = scored();
  const timings = (channels.length ? channels : CHANNELS).map((c) => timing(c, rows));
  const taken = listPosts().filter((p) => p.status === "scheduled" && p.scheduledAt).map((p) => Date.parse(p.scheduledAt!));
  const zone = getBrand().timeZone;
  const first = Math.ceil(after / 3600_000) * 3600_000;
  let best: { at: number; score: number; day: number; hour: number } | null = null;
  for (let i = 0; i < 7 * 24; i++) {
    const at = first + i * 3600_000;
    const { day, hour } = localTime(at, zone);
    if (hour < 6 || taken.some((t) => Math.abs(t - at) < 2 * 3600_000)) continue;
    // A slight lean toward sooner, so a post is not held six days for a hair's difference.
    const score = timings.reduce((sum, t) => sum + t.score(day, hour), 0) / timings.length - i * 0.0008;
    if (!best || score > best.score) best = { at, score, day, hour };
  }
  const at = best?.at ?? first;
  const where = localTime(at, zone);
  const own = timings.filter((t) => t.basis === "history").length;
  const reason = own === timings.length ? `${DAY_NAMES[where.day]} around ${hourLabel(where.hour)} is when your posts have done best.` : own ? `${DAY_NAMES[where.day]} ${hourLabel(where.hour)}: from your own numbers where there are enough, and common best times for the rest.` : `${DAY_NAMES[where.day]} ${hourLabel(where.hour)} is a commonly recommended time. Ripple switches to your own numbers after ${ENOUGH} posts per platform.`;
  return { at: new Date(at).toISOString(), reason, basis: own === timings.length ? "history" : own ? "mixed" : "starting", timeZone: zone };
}

// ---------- The overview the Insights page shows ----------

export function overview() {
  const rows = scored();
  const doc = statsDoc();
  const posts = listPosts();
  const sum = (list: Scored[], pick: (s: SocialStats) => number | null) => (list.some((r) => pick(r.stats) != null) ? list.reduce((n, r) => n + (pick(r.stats) ?? 0), 0) : null);
  const platforms = CHANNELS.map((channel) => {
    const mine = rows.filter((r) => r.channel === channel);
    return { channel, name: CHANNEL_NAMES[channel], source: STATS_SOURCE[channel], connected: channelReady(channel), posts: mine.length, views: sum(mine, (s) => s.views), likes: sum(mine, (s) => s.likes), comments: sum(mine, (s) => s.comments), shares: sum(mine, (s) => s.shares), times: bestTimes(channel, rows) };
  });

  // One line per post: its platforms side by side, and one score across them.
  const perPost = posts.filter((p) => Object.values(p.results).some((r) => r?.ok)).map((post) => {
    const mine = rows.filter((r) => r.postId === post.id);
    const indexes = mine.map((r) => r.index).filter((v): v is number => v != null);
    const at = Object.values(post.results).find((r) => r?.ok)?.at ?? post.createdAt;
    return {
      id: post.id, at, mediaId: post.mediaId && getMedia(post.mediaId) ? post.mediaId : undefined, title: post.title, caption: captionFor(post, post.channels[0]).slice(0, 220),
      index: indexes.length ? Math.round((indexes.reduce((a, b) => a + b, 0) / indexes.length) * 100) / 100 : null,
      views: sum(mine, (s) => s.views), likes: sum(mine, (s) => s.likes), comments: sum(mine, (s) => s.comments), shares: sum(mine, (s) => s.shares),
      channels: post.channels.filter((c) => post.results[c]?.ok).map((c) => ({ channel: c, url: post.results[c]?.url, stats: doc[key(post.id, c)]?.stats ?? null, error: doc[key(post.id, c)]?.error, checkedAt: doc[key(post.id, c)]?.at, index: mine.find((r) => r.channel === c)?.index ?? null })),
    };
  });
  const ranked = perPost.filter((p) => p.index != null).sort((a, b) => b.index! - a.index!);

  // The week as a grid: for each day and block of hours, how posts sent then did.
  const grid: { day: number; hour: number; posts: number; index: number }[] = [];
  const cells = new Map<string, number[]>();
  for (const r of rows) {
    if (r.index == null) continue;
    const t = localTime(r.at);
    const k = `${t.day}:${Math.floor(t.hour / 3) * 3}`;
    cells.set(k, [...(cells.get(k) ?? []), r.index]);
  }
  for (const [k, list] of cells) grid.push({ day: Number(k.split(":")[0]), hour: Number(k.split(":")[1]), posts: list.length, index: Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 100) / 100 });

  return {
    timeZone: getBrand().timeZone, posts: perPost.length, scored: ranked.length,
    platforms, rows: perPost.slice(0, 200),
    best: ranked.length >= 4 ? ranked.slice(0, 3) : [], worst: ranked.length >= 4 ? ranked.slice(-3).reverse() : [],
    grid, hashtags: hashtagTable(rows),
    learnings: getLearnings(),
    checkedAt: Object.values(doc).map((d) => d.at).sort().pop() ?? null,
  };
}

/** Each hashtag used at least twice, with how the posts carrying it did against the usual. */
function hashtagTable(rows: Scored[]) {
  const by = new Map<string, number[]>();
  for (const r of rows) if (r.index != null) for (const tag of hashtagsIn(r.caption)) by.set(tag, [...(by.get(tag) ?? []), r.index]);
  return [...by.entries()].filter(([, list]) => list.length >= 2).map(([tag, list]) => ({ tag, posts: list.length, index: Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 100) / 100 })).sort((a, b) => b.index - a.index).slice(0, 40);
}

// ---------- Learning from it ----------

export type Learnings = { text: string; at: string; posts: number; by: "model" | "rules" };
export const getLearnings = () => store.read<Learnings | null>("learnings", null);

/** The plain facts the lessons are drawn from. Worked out in code, so the model interprets numbers rather than inventing them. */
function factSheet(rows: Scored[]) {
  const withIndex = rows.filter((r) => r.index != null);
  const avg = (list: Scored[]) => (list.length ? Math.round((list.reduce((n, r) => n + r.index!, 0) / list.length) * 100) / 100 : null);
  const lines: string[] = [];
  for (const channel of CHANNELS) {
    const mine = withIndex.filter((r) => r.channel === channel);
    if (mine.length < 3) continue;
    const t = bestTimes(channel, rows);
    lines.push(`${CHANNEL_NAMES[channel]}: ${mine.length} posts scored.${t.basis === "history" ? ` Best times so far: ${t.slots.map((s) => s.label).join(", ")}.` : ""}`);
  }
  const byDay = DAY_NAMES.map((name, day) => ({ name, list: withIndex.filter((r) => localTime(r.at).day === day) })).filter((d) => d.list.length >= 2).map((d) => `${d.name} ${avg(d.list)} (${d.list.length} posts)`);
  if (byDay.length) lines.push(`Average score by day posted (1.0 is typical): ${byDay.join("; ")}.`);
  const parts = [["morning, 6am to noon", 6, 12], ["afternoon, noon to 5pm", 12, 17], ["evening, 5pm to 10pm", 17, 22], ["late, after 10pm", 22, 30]] as const;
  const byPart = parts.map(([name, from, to]) => ({ name, list: withIndex.filter((r) => { const h = localTime(r.at).hour; const hh = h < 6 ? h + 24 : h; return hh >= from && hh < to; }) })).filter((p) => p.list.length >= 2).map((p) => `${p.name} ${avg(p.list)} (${p.list.length})`);
  if (byPart.length) lines.push(`Average score by time of day: ${byPart.join("; ")}.`);
  const short = withIndex.filter((r) => [...r.caption].length < 120), long = withIndex.filter((r) => [...r.caption].length >= 120);
  if (short.length >= 2 && long.length >= 2) lines.push(`Captions under 120 characters average ${avg(short)}; longer ones ${avg(long)}.`);
  const lengths = withIndex.map((r) => ({ r, s: r.mediaId ? getMedia(r.mediaId)?.seconds : undefined })).filter((x) => x.s);
  const brief = lengths.filter((x) => x.s! <= 15).map((x) => x.r), longer = lengths.filter((x) => x.s! > 15).map((x) => x.r);
  if (brief.length >= 2 && longer.length >= 2) lines.push(`Videos of 15 seconds or less average ${avg(brief)}; longer ones ${avg(longer)}.`);
  const tags = hashtagTable(rows);
  if (tags.length) lines.push(`Hashtags by average score: ${tags.slice(0, 6).map((t) => `${t.tag} ${t.index} (${t.posts})`).join(", ")}${tags.length > 6 ? `; weakest: ${tags.slice(-3).map((t) => `${t.tag} ${t.index}`).join(", ")}` : ""}.`);
  return lines;
}

const Lessons = z.object({ lessons: z.array(z.string()).min(1).max(8) });

/** Rewrites the lessons from the numbers as they stand. Needs at least four scored posts. */
export async function learn(): Promise<Learnings> {
  const rows = scored();
  const withIndex = rows.filter((r) => r.index != null).sort((a, b) => b.index! - a.index!);
  if (withIndex.length < 4) throw new Error(`There is not enough to learn from yet: ${withIndex.length} posts have numbers that can be compared, and it takes at least 4 (with 3 on the same platform).`);
  const facts = factSheet(rows);
  const show = (r: Scored) => `- ${r.index}× on ${CHANNEL_NAMES[r.channel]}, ${DAY_NAMES[localTime(r.at).day]} ${hourLabel(localTime(r.at).hour)}, ${r.stats.views ?? "?"} views: "${r.caption.replace(/\s+/g, " ").slice(0, 200)}"`;
  let text = "", by: Learnings["by"] = "rules";
  if (hasLLM()) {
    try {
      const out = await structured({
        schema: Lessons,
        effort: "medium",
        system:
          "You are looking at how a channel's short videos performed, to tell the person writing the next one what to do differently. Each post has a score against the usual post on the same platform: 1.0 is typical, 2.0 is twice as good, 0.5 half.\n" +
          "Write 3 to 8 lessons. Each is one plain sentence that can be acted on (when to post, how to open a caption, what subjects, length or hashtags to favour or drop), followed by the evidence in brackets. Only say what the numbers support. With few posts, say so and keep the lesson tentative. Do not restate a number without saying what to do about it. No lesson about things not in the data.",
        user: `Facts worked out from ${withIndex.length} scored posts:\n${facts.join("\n")}\n\nBest posts:\n${withIndex.slice(0, 6).map(show).join("\n")}\n\nWorst posts:\n${withIndex.slice(-6).reverse().map(show).join("\n")}`,
      });
      text = out.lessons.map((l) => `- ${l.trim()}`).join("\n");
      by = "model";
    } catch (error) {
      console.error("learn:", error);
    }
  }
  if (!text) text = facts.map((f) => `- ${f}`).join("\n") || "- Not enough variety in the posts yet to say what works.";
  const saved: Learnings = { text, at: new Date().toISOString(), posts: withIndex.length, by };
  store.write("learnings", saved);
  return saved;
}

/** What Crest is told about how the channel is doing, in a few lines. */
export function insightBrief() {
  const o = overview();
  const lines = o.platforms.filter((p) => p.posts).map((p) => `${p.name}: ${p.posts} posts, ${p.views ?? "no"} views, ${p.likes ?? 0} likes, ${p.comments ?? 0} comments.`);
  return [lines.join("\n"), o.learnings ? `Lessons from the numbers (${o.learnings.at.slice(0, 10)}):\n${o.learnings.text}` : ""].filter(Boolean).join("\n\n");
}

// ---------- Timer ----------

const g = globalThis as unknown as { __hubInsightTimer?: NodeJS.Timeout; __hubInsightBusy?: boolean };

async function tick() {
  if (g.__hubInsightBusy) return;
  g.__hubInsightBusy = true;
  try {
    for (const workspace of workspaceIds()) {
      await withWorkspace(workspace, async () => {
        if (!listPosts().some((p: Post) => Object.values(p.results).some((r) => r?.ok))) return;
        await refreshStats();
        // The lessons are rewritten when there is something new to learn from, at most once a day.
        const count = scored().filter((r) => r.index != null).length;
        const last = getLearnings();
        if (count >= 4 && (!last || (count !== last.posts && Date.now() - Date.parse(last.at) > 24 * 3600_000))) await learn().catch((error) => console.error("learn:", error));
      });
    }
  } catch (error) {
    console.error("insights timer:", error);
  } finally {
    g.__hubInsightBusy = false;
  }
}

export function ensureInsights() {
  if (PUBLIC_DEMO || g.__hubInsightTimer) return;
  g.__hubInsightTimer = setInterval(tick, 10 * 60_000);
  g.__hubInsightTimer.unref?.();
}
