import { z } from "zod";
import * as store from "./store";
import { CAN_REPLY, CHANNELS, CHANNEL_NAMES, channelReady, postComments, sendReply, type Channel } from "./social";
import { captionFor, listPosts } from "./posts";
import { brandBrief } from "./brand";
import { localTime } from "./insights";
import { hasLLM, structured } from "./llm";
import { PUBLIC_DEMO, withWorkspace } from "./session";
import { audit, workspaceIds } from "./auth";
import { notify, REPLY_KINDS, type ReplyKind } from "./notify";
import { meter } from "./usage";

// Replies: the comments people leave on what Ripple posted, each with an answer
// written in the brand's voice. Per platform, answers are either held for a
// person to send, or sent on their own after a short wait and only inside the
// hours set here. Nothing is sent on its own until someone switches that on
// for the platform, and a few things never are: anything that looks like spam,
// and complaints, which get a draft and a person.

export type Mode = "off" | "draft" | "auto";
export type ReplySettings = {
  modes: Record<Channel, Mode>;
  /** Who switched automatic sending on for a platform, and when. */
  autoBy: Partial<Record<Channel, { email: string; at: string }>>;
  /** Minutes to wait before an automatic answer goes out, so it does not look instant. */
  delayMinutes: number;
  /** Answers only go out between these hours, in the brand's time zone. */
  fromHour: number;
  toHour: number;
  /** How the answers should sound, and anything they must or must not say. */
  guidance: string;
  /** Comments on posts older than this many days are not watched. */
  watchDays: number;
};
const DEFAULT: ReplySettings = { modes: { tiktok: "off", instagram: "draft", youtube: "draft", facebook: "draft", x: "draft" }, autoBy: {}, delayMinutes: 10, fromHour: 8, toHour: 22, guidance: "", watchDays: 14 };

export function replySettings(): ReplySettings {
  const saved = store.read<Partial<ReplySettings>>("reply-settings", {});
  return { ...DEFAULT, ...saved, modes: { ...DEFAULT.modes, ...(saved.modes ?? {}), tiktok: "off" }, autoBy: saved.autoBy ?? {} };
}

export function saveReplySettings(input: Record<string, any>, who: { email: string; workspaceId: string } | null) {
  const before = replySettings();
  const num = (v: unknown, fallback: number, min: number, max: number) => (v === undefined || !Number.isFinite(Number(v)) ? fallback : Math.min(Math.max(Math.round(Number(v)), min), max));
  const next: ReplySettings = { ...before, modes: { ...before.modes }, autoBy: { ...before.autoBy }, delayMinutes: num(input.delayMinutes, before.delayMinutes, 0, 720), fromHour: num(input.fromHour, before.fromHour, 0, 23), toHour: num(input.toHour, before.toHour, 1, 24), watchDays: num(input.watchDays, before.watchDays, 1, 60), guidance: input.guidance === undefined ? before.guidance : String(input.guidance).trim().slice(0, 2000) };
  if (next.toHour <= next.fromHour) throw new Error("The sending hours need an end later than the start.");
  for (const channel of CHANNELS) {
    const mode = input.modes?.[channel];
    if (mode !== "off" && mode !== "draft" && mode !== "auto") continue;
    if (!CAN_REPLY[channel] && mode !== "off") throw new Error(`${CHANNEL_NAMES[channel]} does not let apps read or answer comments, so there is nothing to switch on.`);
    if (mode === "auto" && before.modes[channel] !== "auto") {
      next.autoBy[channel] = { email: who?.email ?? "", at: new Date().toISOString() };
      if (who) audit(who, "automatic replies switched on", CHANNEL_NAMES[channel]);
    }
    if (mode !== "auto" && before.modes[channel] === "auto") {
      delete next.autoBy[channel];
      if (who) audit(who, "automatic replies switched off", CHANNEL_NAMES[channel]);
    }
    next.modes[channel] = mode;
  }
  store.write("reply-settings", next);
  // Anything waiting to go out on a platform that is no longer automatic goes back to being a draft.
  const items = listComments();
  let changed = false;
  for (const c of items) if (c.status === "scheduled" && c.auto && next.modes[c.channel] !== "auto") { c.status = "drafted"; c.sendAt = undefined; c.auto = false; changed = true; }
  if (changed) save(items);
  return replySettings();
}

export type CommentItem = {
  id: string; channel: Channel; postId: string; /** The platform's id for the post and for the comment. */ remotePostId: string; commentId: string;
  author: string; text: string; at: string; kind: ReplyKind;
  status: "new" | "drafted" | "scheduled" | "sent" | "skipped" | "failed";
  /** The answer as written so far, and once sent, as it went out. */
  draft?: string; sendAt?: string; sentAt?: string; sentBy?: string; error?: string;
  /** Scheduled by Ripple on its own rather than by a person. */
  auto?: boolean;
  /** Why it is waiting for a person when the platform is on automatic. */
  held?: string;
};
export const listComments = () => store.read<CommentItem[]>("comments", []);
const save = (items: CommentItem[]) => store.write("comments", items.slice(0, 2000));
function patch(id: string, change: (c: CommentItem) => void) {
  const items = listComments();
  const item = items.find((c) => c.id === id);
  if (!item) throw new Error("That comment is no longer in the list.");
  change(item);
  save(items);
  return item;
}

/** The first moment at or after `from` that falls inside the sending hours. */
function inWindow(from: number, s = replySettings()) {
  let at = from;
  for (let i = 0; i < 48; i++) {
    const { hour } = localTime(at);
    if (hour >= s.fromHour && hour < s.toHour) return at;
    at = Math.floor(at / 3600_000) * 3600_000 + 3600_000;
  }
  return from;
}

const LOOKS_LIKE_SPAM = /https?:\/\/|www\.|\b(t\.me|wa\.me|bit\.ly)\b|\b(dm me|check my (profile|bio|page)|promote (it|your)|crypto giveaway|earn \$?\d+)/i;

const Written = z.object({ items: z.array(z.object({ n: z.number(), kind: z.enum(REPLY_KINDS), reply: z.string() })) });

/** Sorts a batch of comments and writes an answer to each, in one call to the model. */
async function write(batch: CommentItem[], hint = "") {
  const s = replySettings();
  const posts = listPosts();
  const out = await structured({
    schema: Written,
    effort: "low",
    system:
      `You answer comments on a brand's short videos, as the brand.\n\n${brandBrief()}\n\n` +
      (s.guidance ? `How the answers should be:\n${s.guidance}\n\n` : "") +
      `For each comment give:\n- kind: question (asks something), praise (likes it), lead (wants to buy, book, work together or be contacted), complaint (unhappy, or reporting a problem), spam (selling, scams, links, begging for follows), other.\n` +
      `- reply: a short answer in the language the comment is written in, the way a person at the brand would type it: one or two sentences, no hashtags, no "Great question!", no sign-off. Use the commenter's name only if it reads naturally. Answer a question only from what the brand facts and the post say; if the answer is not there, say you will find out or point them to the link, never make one up. For a lead, thank them and say how to take the next step using only the link above. For a complaint, acknowledge it plainly, do not argue and do not promise anything. For spam, reply with an empty string. On X keep it under 240 characters.` +
      (hint ? `\n\nThe person asked for this change to the reply: ${hint}` : ""),
    user: batch.map((c, i) => `#${i + 1} on ${CHANNEL_NAMES[c.channel]}, under the post "${captionFor(posts.find((p) => p.id === c.postId) ?? { text: "", texts: {} }, c.channel).replace(/\s+/g, " ").slice(0, 240)}"\nFrom ${c.author || "someone"}: ${c.text.slice(0, 600)}`).join("\n\n"),
  });
  return new Map(out.items.map((item) => [batch[item.n - 1]?.id, item] as const));
}

/** Decides what happens to freshly written answers: held as drafts, or lined up to go out. */
function place(item: CommentItem, kind: ReplyKind, reply: string, s: ReplySettings) {
  item.kind = LOOKS_LIKE_SPAM.test(item.text) ? "spam" : kind;
  item.draft = item.kind === "spam" ? undefined : reply.trim() || undefined;
  if (item.kind === "spam") { item.status = "skipped"; item.held = "Looks like spam, so it was not answered."; return; }
  if (!item.draft) { item.status = "new"; return; }
  if (s.modes[item.channel] === "auto" && item.kind !== "complaint") {
    item.status = "scheduled";
    item.auto = true;
    item.sendAt = new Date(inWindow(Date.now() + s.delayMinutes * 60_000, s)).toISOString();
  } else {
    item.status = "drafted";
    item.held = s.modes[item.channel] === "auto" ? "A complaint is always left for a person to answer." : undefined;
  }
}

/** Looks for new comments on recent posts, and writes answers to them. */
export async function checkComments() {
  const s = replySettings();
  const items = listComments();
  // Comments cleared from the list stay known, so they are not fetched and answered a second time.
  const known = new Set([...items.map((c) => `${c.channel}:${c.commentId}`), ...store.read<string[]>("comments-seen", [])]);
  const since = Date.now() - s.watchDays * 86400_000;
  const fresh: CommentItem[] = [];
  const errors: string[] = [];
  for (const post of listPosts()) {
    for (const channel of post.channels) {
      const result = post.results[channel];
      if (!result?.ok || !result.id || Date.parse(result.at) < since || s.modes[channel] === "off" || !CAN_REPLY[channel] || !channelReady(channel)) continue;
      try {
        for (const c of await postComments(channel, result.id)) {
          if (c.own || known.has(`${channel}:${c.id}`)) continue;
          known.add(`${channel}:${c.id}`);
          fresh.push({ id: store.id("cmt"), channel, postId: post.id, remotePostId: result.id, commentId: c.id, author: c.author, text: c.text.slice(0, 2000), at: c.at || new Date().toISOString(), kind: "other", status: "new" });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!errors.includes(message)) errors.push(message);
      }
    }
  }
  if (fresh.length && hasLLM()) {
    for (let i = 0; i < fresh.length && i < 60; i += 10) {
      const batch = fresh.slice(i, i + 10);
      try {
        const written = await write(batch);
        for (const item of batch) { const w = written.get(item.id); if (w) place(item, w.kind, w.reply, s); }
      } catch (error) {
        console.error("reply drafting:", error);
      }
    }
  } else for (const item of fresh) if (LOOKS_LIKE_SPAM.test(item.text)) { item.kind = "spam"; item.status = "skipped"; item.held = "Looks like spam, so it was not answered."; }
  if (fresh.length) {
    save([...fresh, ...listComments()]);
    const waiting = fresh.filter((c) => c.status === "drafted" || c.status === "new");
    for (const kind of REPLY_KINDS) {
      const of = waiting.filter((c) => c.kind === kind);
      if (of.length) await notify({ kind: "reply", reply: kind, title: of.length === 1 ? `New comment from ${of[0].author || "someone"} on ${CHANNEL_NAMES[of[0].channel]}` : `${of.length} new comments to answer`, body: of[0].text.slice(0, 200), href: "/replies" });
    }
  }
  store.write("comments-checked", { at: new Date().toISOString(), errors: errors.slice(0, 5) });
  return { found: fresh.length, errors };
}
export const lastCheck = () => store.read<{ at: string; errors: string[] } | null>("comments-checked", null);

async function deliver(id: string, by: string) {
  const item = listComments().find((c) => c.id === id);
  if (!item?.draft) return;
  try {
    await sendReply(item.channel, item.commentId, item.draft);
    meter("send", `${CHANNEL_NAMES[item.channel]} reply`);
    patch(id, (c) => { c.status = "sent"; c.sentAt = new Date().toISOString(); c.sentBy = by; c.error = undefined; c.sendAt = undefined; });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    patch(id, (c) => { c.status = "failed"; c.error = message; c.sendAt = undefined; });
    throw error;
  }
}

/** Sends the answer now, as written or as edited. */
export async function sendNow(id: string, text: unknown, who: { email: string; workspaceId: string } | null) {
  if (PUBLIC_DEMO) throw new Error("Replying is switched off in the public demo.");
  const body = String(text ?? "").trim();
  const item = patch(id, (c) => {
    if (c.status === "sent") throw new Error("That comment has already been answered.");
    if (body) c.draft = body;
    if (!c.draft) throw new Error("Write the reply first.");
    c.auto = false;
  });
  await deliver(id, who?.email ?? "");
  if (who) audit(who, "reply sent", `${CHANNEL_NAMES[item.channel]}: ${item.draft!.slice(0, 80)}`);
  return listComments().find((c) => c.id === id)!;
}

/** Lines the answer up for a set time, or with no time, for the next moment inside the sending hours. */
export function scheduleReply(id: string, text: unknown, at: unknown) {
  const body = String(text ?? "").trim();
  const when = at ? new Date(String(at)) : new Date(inWindow(Date.now() + replySettings().delayMinutes * 60_000));
  if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() - 60_000) throw new Error("Pick a time in the future.");
  return patch(id, (c) => {
    if (c.status === "sent") throw new Error("That comment has already been answered.");
    if (body) c.draft = body;
    if (!c.draft) throw new Error("Write the reply first.");
    c.status = "scheduled"; c.sendAt = when.toISOString(); c.auto = false; c.error = undefined;
  });
}

export const saveDraft = (id: string, text: unknown) => patch(id, (c) => { if (c.status === "sent") throw new Error("That comment has already been answered."); c.draft = String(text ?? "").trim().slice(0, 5000) || undefined; if (c.status === "new" && c.draft) c.status = "drafted"; });
export const skipComment = (id: string) => patch(id, (c) => { if (c.status !== "sent") { c.status = "skipped"; c.sendAt = undefined; } });
export const holdReply = (id: string) => patch(id, (c) => { if (c.status === "scheduled") { c.status = "drafted"; c.sendAt = undefined; c.auto = false; } });

/** Writes the answer again, optionally steered ("shorter", "mention the sale ends Friday"). */
export async function redraft(id: string, hint: unknown) {
  if (!hasLLM()) throw new Error("Connect a model in Connections to write replies.");
  const item = listComments().find((c) => c.id === id);
  if (!item) throw new Error("That comment is no longer in the list.");
  if (item.status === "sent") throw new Error("That comment has already been answered.");
  const written = (await write([item], String(hint ?? "").slice(0, 400))).get(item.id);
  if (!written?.reply.trim()) throw new Error("The model did not write a reply for this one. Write it yourself, or skip the comment.");
  return patch(id, (c) => { c.draft = written.reply.trim(); c.kind = c.kind === "spam" ? "spam" : written.kind; if (c.status !== "scheduled") c.status = "drafted"; });
}

export function clearComments(which: "done" | "all") {
  const items = listComments();
  const kept = which === "all" ? [] : items.filter((c) => c.status !== "sent" && c.status !== "skipped");
  const seen = store.read<string[]>("comments-seen", []);
  store.write("comments-seen", [...new Set([...items.filter((c) => !kept.includes(c)).map((c) => `${c.channel}:${c.commentId}`), ...seen])].slice(0, 5000));
  save(kept);
  return { removed: items.length - kept.length };
}

export function repliesOverview() {
  const s = replySettings();
  return {
    settings: s, comments: listComments().slice(0, 400), checked: lastCheck(), hasModel: hasLLM(),
    platforms: CHANNELS.map((channel) => ({ channel, name: CHANNEL_NAMES[channel], canReply: CAN_REPLY[channel], connected: channelReady(channel), mode: s.modes[channel] })),
  };
}

// ---------- Timer ----------
// Every minute: send what is due. Every fifteen: look for new comments.

const g = globalThis as unknown as { __hubReplyTimer?: NodeJS.Timeout; __hubReplyBusy?: boolean; __hubReplyRound?: number };
const PER_ROUND = 5; // answers sent per platform per minute, so a flood of comments never becomes a flood of replies

async function tick() {
  if (g.__hubReplyBusy) return;
  g.__hubReplyBusy = true;
  const round = (g.__hubReplyRound = (g.__hubReplyRound ?? 0) + 1);
  try {
    for (const workspace of workspaceIds()) {
      await withWorkspace(workspace, async () => {
        const s = replySettings();
        if (round % 15 === 1 && CHANNELS.some((c) => s.modes[c] !== "off") && listPosts().some((p) => Object.values(p.results).some((r) => r?.ok))) {
          await checkComments().catch((error) => console.error("comments:", error));
        }
        const now = Date.now();
        const sentThisRound: Partial<Record<Channel, number>> = {};
        let autoSent = 0;
        for (const item of listComments().filter((c) => c.status === "scheduled" && c.sendAt && Date.parse(c.sendAt) <= now).reverse()) {
          if (item.auto && s.modes[item.channel] !== "auto") { holdReply(item.id); continue; }
          if ((sentThisRound[item.channel] ?? 0) >= PER_ROUND) continue;
          sentThisRound[item.channel] = (sentThisRound[item.channel] ?? 0) + 1;
          try {
            await deliver(item.id, item.auto ? "Ripple" : "scheduled");
            if (item.auto) autoSent++;
          } catch (error) {
            await notify({ kind: "failure", title: `A reply on ${CHANNEL_NAMES[item.channel]} did not send`, body: error instanceof Error ? error.message : String(error), href: "/replies" });
          }
        }
        if (autoSent) await notify({ kind: "autoSent", title: autoSent === 1 ? "Ripple answered a comment" : `Ripple answered ${autoSent} comments`, body: "Sent on their own, as set on the Replies page.", href: "/replies" });
      });
    }
  } catch (error) {
    console.error("reply timer:", error);
  } finally {
    g.__hubReplyBusy = false;
  }
}

export function ensureReplies() {
  if (PUBLIC_DEMO || g.__hubReplyTimer) return;
  g.__hubReplyTimer = setInterval(tick, 60_000);
  g.__hubReplyTimer.unref?.();
}
