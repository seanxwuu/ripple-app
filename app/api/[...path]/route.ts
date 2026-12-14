import { NextResponse } from "next/server";
import * as usage from "@/lib/usage";
import * as store from "@/lib/store";
import fs from "node:fs";
import * as backup from "@/lib/backup";
import { ensureMemoryWatch, healthOverview } from "@/lib/health";
import { getJob, resumeJobs } from "@/lib/jobs";
import { chat, confirmAction, type Ripple } from "@/lib/chat";
import * as chatRuns from "@/lib/chat-runs";
import * as conversations from "@/lib/conversations";
import * as media from "@/lib/media";
import { canMake, MAKE_KINDS, mediaTools, startGeneration } from "@/lib/mediagen";
import { startEdit } from "@/lib/edit";
import { startPipeline } from "@/lib/pipeline";
import { activeBrain, canSpeak, hasLLM, heard, llmError, setBrain, speech, VOICES } from "@/lib/llm";
import { companyTool, describeConnections, removeConnection, pauseConnection, saveConnection, storedSetting as connectionSetting } from "@/lib/connections";
import { testConnection } from "@/lib/connection-tests";
import { newSid, PUBLIC_DEMO, SESSION_COOKIE, validSid, withSession, withWorkspace } from "@/lib/session";
import * as demos from "@/lib/demos";
import * as brand from "@/lib/brand";
import * as insights from "@/lib/insights";
import * as mail from "@/lib/mailer";
import * as browser from "@/lib/browser";
import * as auth from "@/lib/auth";
import * as twoFactor from "@/lib/twofactor";
import { STRICT_URLS } from "@/lib/safe-fetch";
import * as social from "@/lib/social";
import * as posts from "@/lib/posts";
import * as knowledge from "@/lib/knowledge";
import { documentText } from "@/lib/doc-text";
import { deleteDocument, DOC_FORMATS, listDocuments, readDocument } from "@/lib/documents";
import * as notifications from "@/lib/notify";
import * as replies from "@/lib/replies";
import { slackEvent } from "@/lib/slack";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Ctx = { params: Promise<{ path: string[] }> };

/** A library file, whole or the part a video player asked for. Players seek by asking for ranges. */
function fileResponse(request: Request, file: string, type: string, cache: string, name?: string) {
  const size = fs.statSync(file).size;
  const headers: Record<string, string> = { "Content-Type": type, "Cache-Control": cache, "X-Content-Type-Options": "nosniff", "Accept-Ranges": "bytes", ...(name ? { "Content-Disposition": `inline; filename="${name}"` } : {}) };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (range && (range[1] || range[2]) && size > 0) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = Math.min(range[1] && range[2] ? Number(range[2]) : size - 1, size - 1, start + 8 * 1024 * 1024 - 1);
    if (start > end || start >= size) return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    const fd = fs.openSync(file, "r");
    const chunk = Buffer.alloc(end - start + 1);
    try { fs.readSync(fd, chunk, 0, chunk.length, start); } finally { fs.closeSync(fd); }
    return new NextResponse(new Uint8Array(chunk), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(chunk.length) } });
  }
  return new NextResponse(new Uint8Array(fs.readFileSync(file)), { headers: { ...headers, "Content-Length": String(size) } });
}

// A browser only sends Origin on cross-site or state-changing requests. If it
// is there and names another site, the request did not come from this app.
function crossSite(request: Request) {
  if (request.method === "GET") return false;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

// Per-caller request budget: generous for a person, tight enough to blunt a script.
const hits = new Map<string, { count: number; resetAt: number }>();
function overLimit(key: string, limit = Number(process.env.HUB_RATE_LIMIT || 600)) {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.resetAt < now) {
    if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt < now) hits.delete(k);
    hits.set(key, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  return ++entry.count > limit;
}
class NotFound extends Error {}

async function handle(request: Request, ctx: Ctx, user: auth.User | null) {
  // With login on, only admins and workspace owners may change connections.
  /** For what lives in a person's own environment: theirs to change. A visitor on a locked demo link still can't. */
  const mine = () => { if (user?.guest) manage(); };
  const manage = () => {
    if (user && !auth.canManage(user)) throw new Error("Only the workspace owner or an admin can change this.");
  };
  const note = (event: string, detail = "") => user && auth.audit(user, event, detail);
  const me = user?.email ?? "";
  // A visitor from the public trial link can set everything up, but nothing goes out until they have an account.
  const sender = () => {
    if (user?.trial) throw new Error("Create an account first (Account, in the side bar). Trial workspaces can build everything but cannot send until then.");
  };
  /** Whose personal things these are: a signed-in person, a demo guest, or the one local user. */
  const who = user?.id ?? "local";
  const [a, b, c] = (await ctx.params).path;
  const method = request.method;
  const body = async () => (await request.json().catch(() => ({}))) as Record<string, any>;
  const route = `${method} ${a}${b ? "/:id" : ""}${c ? `/${c}` : ""}`;
  // Crest doing what a tab does: the same action, as the same person, with the same checks.
  const inner: Ripple = (verb, path, payload) =>
    handle(new Request(new URL(`/api/${path}`, request.url), { method: verb, headers: { "Content-Type": "application/json" }, body: verb === "GET" || payload === undefined ? undefined : JSON.stringify(payload) }), { params: Promise.resolve({ path: path.split("?")[0].split("/").filter(Boolean).map(decodeURIComponent) }) }, user);


  switch (route) {
    case "GET status":
      return { llm: hasLLM(), brain: activeBrain()?.name ?? null, model: activeBrain()?.model ?? "", publicDemo: PUBLIC_DEMO, platforms: social.CHANNELS.map((c) => ({ id: c, name: social.CHANNEL_NAMES[c], ready: social.canPost(c) })), tools: mediaTools() };
    // Getting started: what a new workspace has and has not done yet, worked out from what is there.
    case "GET onboarding": {
      const all = posts.listPosts();
      return {
        hidden: store.read<boolean>(`onboarding-hidden-${who}`, false),
        trial: Boolean(user?.trial),
        steps: {
          model: hasLLM(), brand: Boolean(brand.getBrand().about.trim()), platform: social.CHANNELS.some((c) => social.canPost(c)), tool: canMake("video"),
          video: media.listMedia().some((m) => m.kind === "video"), post: all.length > 0, replies: social.CHANNELS.some((c) => replies.replySettings().modes[c] === "auto"),
        },
      };
    }
    case "PUT onboarding":
      store.write(`onboarding-hidden-${who}`, (await body()).hidden === true);
      return { ok: true };

    case "GET jobs/:id": {
      const job = getJob(b);
      if (!job) throw new NotFound();
      return job;
    }

    case "GET connections":
      return { ...describeConnections(), brain: activeBrain()?.id ?? null, auth: auth.AUTH, canManage: !user || auth.canManage(user), strictUrls: STRICT_URLS, redirects: { youtube: social.oauthRedirect(social.siteOrigin(request), "youtube"), tiktok: social.oauthRedirect(social.siteOrigin(request), "tiktok") }, accounts: Object.fromEntries(social.CHANNELS.map((c) => [c, { ready: social.canPost(c), account: social.channelAccount(c), todo: social.channelBlocker(c) }])), slackEvents: `${social.siteOrigin(request)}/api/slack/events`, publicUrl: mail.siteUrl() };
    case "PUT connections/:id":
      if (companyTool(b)) manage(); else mine();
      saveConnection(b, (await body()).values ?? {});
      note("connection saved", b);
      return { ok: true };
    case "POST connections/:id/pause": {
      if (companyTool(b)) manage(); else mine();
      const on = (await body()).paused !== false;
      pauseConnection(b, on);
      note(on ? "connection paused" : "connection resumed", b);
      return { ok: true, paused: on };
    }
    case "DELETE connections/:id":
      if (companyTool(b)) manage(); else mine();
      removeConnection(b);
      note("connection removed", b);
      return { ok: true };
    case "POST connections/:id/test":
      if (PUBLIC_DEMO) throw new Error("Connections are switched off in the public demo.");
    {
      // The result also feeds the Health page: a passing test clears an earlier failure.
      const tested = await testConnection(b);
      usage.noteConnection(b, tested.ok, tested.message);
      return tested;
    }
    case "PUT brain":
      if (PUBLIC_DEMO) throw new Error("Connections are switched off in the public demo.");
      manage();
      setBrain(String((await body()).id));
      note("brain changed", activeBrain()?.name ?? "");
      return { ok: true };

    // The brand and a profile for each platform (lib/brand.ts).
    case "GET brand":
      return { brand: brand.getBrand(), profiles: brand.getProfiles(), platforms: social.CHANNELS.map((c) => ({ id: c, name: social.CHANNEL_NAMES[c], format: brand.PLATFORM_FORMATS[c], limit: social.LIMITS[c], ready: social.canPost(c), account: social.channelAccount(c), todo: social.channelBlocker(c), canReply: social.CAN_REPLY[c], times: insights.bestTimes(c) })), canManage: !user || auth.canManage(user) };
    case "PUT brand": {
      manage();
      const saved = brand.saveBrand(await body());
      note("brand saved", saved.name);
      return saved;
    }
    case "PUT profiles/:id": {
      manage();
      const saved = brand.saveProfile(b, await body());
      note("profile saved", b);
      return saved;
    }

    // Signing in to YouTube or TikTok: start sends the browser there, and it comes back to the same address with a code.
    case "GET oauth/:id": {
      if (b !== "youtube" && b !== "tiktok") throw new NotFound();
      if (PUBLIC_DEMO) throw new Error("Connections are switched off in the public demo.");
      manage();
      const origin = social.siteOrigin(request);
      const query = new URL(request.url).searchParams;
      if (!query.has("code") && !query.has("error")) return NextResponse.redirect(social.oauthStart(b, origin));
      let result: string;
      try {
        const done = await social.oauthFinish(b, origin, query);
        note(`${b === "youtube" ? "YouTube" : "TikTok"} signed in`, done.name);
        usage.noteConnection(b, true);
        result = `ok:${b === "youtube" ? "YouTube" : "TikTok"} is connected as ${done.name}.`;
      } catch (error) {
        result = `error:${error instanceof Error ? error.message : error}`;
      }
      return NextResponse.redirect(`${origin}/connections?note=${encodeURIComponent(result)}`);
    }

    // The Studio: the library, and making and editing what is in it (lib/media.ts, mediagen.ts, edit.ts).
    case "GET studio":
    case "GET media":
      return { items: media.listMedia(), limits: media.MEDIA_LIMITS, tools: mediaTools(), kinds: MAKE_KINDS, can: Object.fromEntries(MAKE_KINDS.map((k) => [k, canMake(k)])), hasModel: hasLLM(), platforms: social.CHANNELS.map((c) => ({ id: c, name: social.CHANNEL_NAMES[c], ready: social.canPost(c) })), off: PUBLIC_DEMO };
    case "POST media": {
      // The file itself is the request body; its name comes in the address.
      if (Number(request.headers.get("content-length") ?? 0) > media.MEDIA_LIMITS.video) throw new Error(`That file is too big. Videos can be up to ${Math.round(media.MEDIA_LIMITS.video / 1024 / 1024)} MB.`);
      const bytes = Buffer.from(await request.arrayBuffer());
      if (!bytes.length) throw new Error("Choose a video, picture or sound file to upload.");
      return media.saveMedia(bytes, { name: new URL(request.url).searchParams.get("name") ?? "", source: "upload", createdBy: me || undefined });
    }
    case "GET media/:id": {
      const found = media.mediaPath(b);
      if (!found) throw new NotFound();
      return fileResponse(request, found.file, found.item.type, "private, max-age=3600", found.item.id);
    }
    case "PUT media/:id":
      return media.renameMedia(b, (await body()).name);
    case "DELETE media/:id":
      if (posts.listPosts().some((p) => p.mediaId === b && (p.status === "draft" || p.status === "scheduled"))) throw new Error("A draft or scheduled post uses this file. Delete or change that post first.");
      media.deleteMedia(b);
      return { ok: true };
    case "POST studio/:id": {
      if (PUBLIC_DEMO) throw new Error("Making things is switched off in the public demo.");
      sender();
      if (b === "generate") return { jobId: startGeneration(await body(), me || undefined).id };
      if (b === "edit") return { jobId: startEdit(await body(), me || undefined).id };
      throw new NotFound();
    }
    // An idea to a finished post in one run (lib/pipeline.ts).
    case "POST pipeline": {
      if (PUBLIC_DEMO) throw new Error("Making things is switched off in the public demo.");
      sender();
      const input = await body();
      const job = startPipeline(input, user);
      note("pipeline started", `${String(input.idea ?? input.mediaId ?? "").slice(0, 80)} → ${input.when ?? "draft"}`);
      return { jobId: job.id };
    }

    // Posts (lib/posts.ts).
    case "GET posts/:id": {
      if (b !== "slot") throw new NotFound();
      const asked = (new URL(request.url).searchParams.get("channels") ?? "").split(",");
      return insights.nextSlot(social.CHANNELS.filter((ch) => asked.includes(ch)));
    }
    case "GET posts":
      return { posts: posts.listPosts(), limits: social.LIMITS, titleLimit: social.YOUTUBE_TITLE, timeZone: brand.getBrand().timeZone, hasModel: hasLLM(), channels: social.CHANNELS.map((ch) => ({ id: ch, name: social.CHANNEL_NAMES[ch], ready: social.canPost(ch), todo: social.channelBlocker(ch), account: social.channelAccount(ch) || brand.getProfile(ch).handle, hashtags: brand.getProfile(ch).hashtags })), publicUrl: Boolean(mail.siteUrl()), off: PUBLIC_DEMO };
    case "POST posts": {
      const input = await body();
      if (input.mode !== "draft") sender();
      return posts.createPost(input, user);
    }
    case "POST posts/:id": {
      if (b === "draft") return posts.draftPost(await body());
      if (b === "clear") return posts.clearFinishedPosts();
      throw new NotFound();
    }
    case "PUT posts/:id":
      return posts.updatePost(b, await body(), user);
    case "DELETE posts/:id":
      posts.deletePost(b);
      note("post deleted", b);
      return { ok: true };
    case "POST posts/:id/approve":
      sender();
      return posts.approvePost(b, await body(), user);
    case "POST posts/:id/unschedule":
      return posts.unschedulePost(b);
    case "POST posts/:id/retry":
      sender();
      return posts.retryPost(b);

    // Insights: the numbers, read back from the platforms, and what they teach (lib/insights.ts).
    case "GET insights":
      return { ...insights.overview(), hasModel: hasLLM() };
    case "POST insights/:id": {
      if (PUBLIC_DEMO) throw new Error("This is switched off in the public demo.");
      if (b === "refresh") return { ...(await insights.refreshStats(true)), ...insights.overview() };
      if (b === "learn") return insights.learn();
      throw new NotFound();
    }

    // Replies: comments and their answers (lib/replies.ts).
    case "GET replies":
      return replies.repliesOverview();
    case "PUT reply-settings":
      manage();
      return replies.saveReplySettings(await body(), user);
    case "POST replies/:id": {
      if (b === "check") { if (PUBLIC_DEMO) throw new Error("This is switched off in the public demo."); return { ...(await replies.checkComments()), ...replies.repliesOverview() }; }
      if (b === "clear") return replies.clearComments((await body()).which === "all" ? "all" : "done");
      throw new NotFound();
    }
    case "PUT replies/:id":
      return replies.saveDraft(b, (await body()).text);
    case "POST replies/:id/send":
      sender();
      return replies.sendNow(b, (await body()).text, user);
    case "POST replies/:id/schedule": {
      sender();
      const input = await body();
      return replies.scheduleReply(b, input.text, input.at);
    }
    case "POST replies/:id/hold":
      return replies.holdReply(b);
    case "POST replies/:id/skip":
      return replies.skipComment(b);
    case "POST replies/:id/redraft":
      return replies.redraft(b, (await body()).hint);

    // What this workspace has used on its connected tools this month (lib/usage.ts).
    // Posting through the browser extension (lib/browser.ts).
    case "GET browser-posting": {
      const s = browser.browserSettings();
      const canSee = !user || auth.canManage(user);
      return { channels: s.channels, auto: s.auto, seenAt: s.seenAt ?? null, key: canSee ? browser.pairingKey() : "", waiting: browser.listBrowserJobs().length, canManage: canSee, site: social.siteOrigin(request) };
    }
    case "PUT browser-posting":
      if (PUBLIC_DEMO) throw new Error("Posting is switched off in the public demo.");
      manage();
      browser.saveBrowserSettings(await body());
      note("browser posting changed", "");
      return { ok: true };
    case "POST browser-posting": {
      if (PUBLIC_DEMO) throw new Error("Posting is switched off in the public demo.");
      manage();
      note("browser pairing code replaced", "");
      return { key: browser.newBrowserKey() };
    }
    case "GET usage":
      return usage.usageOverview();
    // Crest's company sources (lib/knowledge.ts).
    case "GET knowledge":
      return { crawl: knowledge.crawlStatus(), dupes: PUBLIC_DEMO ? 0 : knowledge.duplicates().extra, follows: knowledge.MAX_FOLLOW, filing: PUBLIC_DEMO ? 0 : knowledge.fileMissing(), sources: knowledge.listSources(), ai: activeBrain() !== null, off: PUBLIC_DEMO };
    case "POST knowledge": {
      manage();
      const input = await body();
      const added: unknown[] = [];
      // One link together with the pages and files it links to: read in the background.
      if (input.follow === true && Array.isArray(input.links) && input.links.length) {
        note("company sources added", `following ${String(input.links[0]).slice(0, 120)}`);
        return { crawl: knowledge.addSite(String(input.links[0]), me, String(input.guide ?? "")), added: [], sources: knowledge.listSources() };
      }
      for (const link of (Array.isArray(input.links) ? input.links : []).slice(0, 20)) added.push(await knowledge.addLink(String(link), me));
      if (typeof input.text === "string") added.push(knowledge.addText(String(input.name ?? ""), input.text, me, input.note ? "note" : "file"));
      if (typeof input.file?.data === "string") {
        if (input.file.data.length > 28_000_000) throw new Error("That file is over 20 MB. Split it, or add a link to it instead.");
        added.push(...(await knowledge.addDocument(String(input.name ?? "Document"), Buffer.from(input.file.data, "base64"), me)));
      }
      if (input.image?.data) added.push(await knowledge.addImage(String(input.name ?? "Picture"), { type: String(input.image.type), data: String(input.image.data) }, me));
      note("company sources added", String(added.length));
      return { added, sources: knowledge.listSources() };
    }
    // The words of a dropped document, for boxes that take text (the ICP and competitor notes).
    case "POST document-text": {
      const input = await body();
      if (typeof input.file?.data !== "string") throw new Error("Send a file.");
      if (input.file.data.length > 28_000_000) throw new Error("That file is over 20 MB.");
      const text = await documentText(String(input.name ?? ""), Buffer.from(input.file.data, "base64"));
      return { text: text.slice(0, 60_000), truncated: text.length > 60_000 };
    }
    // Crest picks the sources that fit a described need.
    case "POST knowledge-find":
      return knowledge.findSources(String((await body()).question ?? ""));
    // File a source again by reading it through, or set how it is filed by hand.
    case "POST knowledge/:id/file":
      manage();
      return knowledge.refile(b, await body());
    case "POST knowledge/:id/reread":
      manage();
      return knowledge.rereadSource(b, me);
    case "GET knowledge/:id":
      return knowledge.sourceText(b);
    case "PUT knowledge/:id":
      manage();
      return knowledge.editSource(b, String((await body()).text ?? ""), me);
    // The same link or the same words more than once: keep the best of each and take out the rest.
    case "POST knowledge-dedupe": {
      manage();
      const done = knowledge.removeDuplicates();
      note("duplicate company sources removed", String(done.removed));
      return { ...done, sources: knowledge.listSources() };
    }
    // The link being followed: pause, continue, stop, or undo what it added.
    case "POST knowledge-crawl": {
      manage();
      const action = String((await body()).action ?? "");
      const crawl = knowledge.steerCrawl(action);
      note(`following a link: ${action}`, crawl?.url?.slice(0, 120) ?? "");
      return { crawl, sources: knowledge.listSources() };
    }
    case "DELETE knowledge/:id":
      manage();
      knowledge.removeSource(b);
      return { ok: true };

    // Notifications (lib/notify.ts).
    case "GET notifications": {
      const items = notifications.listNotifications();
      return { items: items.slice(0, 50), unread: items.filter((n) => !n.read).length, settings: notifications.getNotifySettings(), replies: replies.listComments().filter((c) => c.status === "drafted" || c.status === "new").length, drafts: posts.listPosts().filter((p) => p.status === "draft").length };
    }
    case "POST notifications":
      notifications.markNotificationsRead();
      return { ok: true };
    case "DELETE notifications":
      notifications.clearNotifications();
      return { ok: true };
    case "PUT notify-settings":
      mine();
      return notifications.saveNotifySettings(await body());

    // Files Crest wrote (Word, PDF, spreadsheet): the download itself.
    case "GET documents":
      return { documents: listDocuments() };
    case "GET documents/:id": {
      const found = readDocument(b);
      if (!found) throw new NotFound();
      return new NextResponse(new Uint8Array(found.bytes), { headers: { "Content-Type": DOC_FORMATS[found.doc.format], "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": `attachment; filename="${found.doc.name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(found.doc.name)}` } });
    }
    case "DELETE documents/:id":
      mine();
      deleteDocument(b);
      return { ok: true };
    case "GET conversations": {
      const q = new URL(request.url).searchParams;
      return conversations.listConversations(who, Number(q.get("offset")), Number(q.get("limit")));
    }
    case "POST conversations": {
      const input = await body();
      return conversations.saveConversation(who, typeof input.id === "string" ? input.id : undefined, input.turns);
    }
    case "GET conversations/:id": {
      const found = conversations.getConversation(who, b);
      if (!found) throw new NotFound();
      return found;
    }
    case "DELETE conversations/:id":
      conversations.deleteConversation(who, b);
      return { ok: true };
    case "POST chat": {
      const input = await body();
      return chat(input.messages ?? [], me, ["studio", "posts", "replies", "insights"].includes(input.context) ? input.context : "", String(input.lang ?? ""), request.signal, inner, who, input.voice === true, String(input.run ?? "").slice(0, 60));
    }
    // Crest's work runs on the server: the screen starts a run and looks in on it, so closing the tab does not stop it.
    case "POST chat-runs": {
      const input = await body();
      return chatRuns.startRun({ me, who, room: String(input.room ?? "main"), context: ["studio", "posts", "replies", "insights"].includes(input.context) ? input.context : "", lang: String(input.lang ?? ""), voice: input.voice === true, ripple: inner, messages: input.messages ?? [], shown: input.shown, conversation: typeof input.conversation === "string" ? input.conversation : undefined, queue: input.queue });
    }
    case "GET chat-runs":
      return chatRuns.currentRun(who, String(new URL(request.url).searchParams.get("room") ?? "main"));
    case "GET chat-runs/:id":
      return chatRuns.readRun(who, b);
    case "POST chat-runs/:id/stop":
      return chatRuns.stopRun(who, b);
    // Something added while Crest is still working on a message: it reaches the answer in progress.
    case "POST chat-runs/:id/steer":
      return chatRuns.steerRun(who, b, String((await body()).text ?? ""));
    case "POST chat-queue": {
      const input = await body();
      return chatRuns.editQueue(who, String(input.room ?? "main"), String(input.op ?? ""), String(input.text ?? ""), Number(input.index));
    }
    // Crest's answer read aloud in a natural voice. Without a Gemini key the browser's own voice is used instead.
    case "GET voice":
      return { natural: canSpeak() && !PUBLIC_DEMO, voices: VOICES };
    // A short recording turned into words, for browsers that cannot do it themselves.
    case "POST hear": {
      if (PUBLIC_DEMO) return { none: true };
      const input = await body();
      const audio = String(input.audio ?? "");
      if (!audio || audio.length > 6_000_000) throw new Error("That recording is too long. Keep one turn under two minutes.");
      const text = await heard(audio, String(input.type ?? "audio/wav"), String(input.lang ?? ""));
      return text === null ? { none: true } : { text };
    }
    case "POST say": {
      if (PUBLIC_DEMO) return { none: true };
      const input = await body();
      return (await speech(String(input.text ?? ""), String(input.voice ?? ""))) ?? { none: true };
    }
    // The button under a Crest answer: run what it asked to delete, send or publish, or drop it.
    case "POST chat-confirm/:id": {
      const done = await confirmAction(b, who, (await body()).accept !== false, inner);
      if (!done.declined) note("Crest action confirmed", done.summary);
      return done;
    }
    default:
      throw new NotFound();
  }
}

async function run(request: Request, ctx: Ctx, user: auth.User | null = null) {
  try {
    const result = await handle(request, ctx, user);
    return result instanceof NextResponse ? result : NextResponse.json(result);
  } catch (error) {
    if (error instanceof NotFound) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ error: llmError(error) }, { status: 400 });
  }
}

const cookieOf = (request: Request, name: string) => request.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1];

// Sign-in, setup and team management. These run outside any workspace.
async function authRoute(request: Request, path: string[], user: auth.User | null) {
  const body = async () => (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const signedIn = (account: auth.User, stay = false) => {
    const response = NextResponse.json({ user: auth.publicUser(account) });
    const cookie = auth.sessionCookie(account, stay);
    response.cookies.set(cookie.name, cookie.value, cookie.options);
    return response;
  };
  const route = `${request.method} ${path.slice(1, 2).join("/")}${path[2] ? "/:id" : ""}`;
  const admin = () => {
    if (user?.role !== "admin") throw new Error("Only an admin can do that.");
  };
  // Tries to email a link. The link is always returned too, so a failed email never blocks the admin.
  const emailed = async (send: () => Promise<void>) => {
    if (!mail.mailReady()) return { emailed: false };
    try {
      await send();
      return { emailed: true };
    } catch (error) {
      return { emailed: false, emailError: error instanceof Error ? error.message : String(error) };
    }
  };
  try {
    switch (route) {
      case "GET state":
        return NextResponse.json({ auth: true, needsSetup: auth.needsSetup(), user: user ? auth.publicUser(user) : null, mail: mail.mailReady(), stay: user ? auth.cookieStays(cookieOf(request, auth.AUTH_COOKIE)) : false, twoStepMethods: twoFactor.methodsOffered() });
      case "POST setup":
        return signedIn(auth.setup(await body()));
      case "POST login": {
        const account = auth.login(await body(), request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local");
        // With two-step sign-in on, the password alone signs nobody in.
        const step = await auth.afterPassword(account);
        return step ? NextResponse.json(step) : signedIn(account);
      }
      case "POST verify": {
        const input = await body();
        return signedIn(auth.finishTwoStep(input), input.stay === true);
      }
      case "POST resend":
        await auth.resendTwoStep((await body()).ticket);
        return NextResponse.json({ ok: true });
      case "POST accept":
        return signedIn(auth.acceptInvite(await body()));
      case "GET reset":
        return NextResponse.json(auth.resetInfo(new URL(request.url).searchParams.get("token") ?? ""));
      case "POST reset": {
        const account = auth.useReset(await body());
        // A reset link proves the inbox, not the second step: those accounts sign in afterwards as usual.
        return account.twoFactor ? NextResponse.json({ signIn: true }) : signedIn(account);
      }
      case "GET invite":
        return NextResponse.json(auth.inviteInfo(new URL(request.url).searchParams.get("token") ?? ""));
      case "POST forgot": {
        // Same answer whether or not the email has an account.
        if (!mail.mailReady()) throw new Error("This hub can't send email yet. Ask your admin for a reset link.");
        const ask = auth.requestReset((await body()).email, request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local");
        if (ask) await mail.resetEmail(ask.email, ask.token, 1).catch((error) => auth.audit(null, "reset email failed", `${ask.email}: ${error instanceof Error ? error.message : error}`));
        return NextResponse.json({ ok: true });
      }
      case "POST logout": {
        const response = NextResponse.json({ ok: true });
        response.cookies.delete(auth.AUTH_COOKIE);
        return response;
      }
    }
    if (!user) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
    const stays = auth.cookieStays(cookieOf(request, auth.AUTH_COOKIE));
    switch (route) {
      case "POST visit": {
        // An admin steps into another workspace, or back out. The same sign-in carries on; only where it points changes.
        const went = auth.visit(user, (await body()).workspaceId);
        const response = NextResponse.json(went);
        const cookie = auth.sessionCookie(user, stays, went.into);
        response.cookies.set(cookie.name, cookie.value, cookie.options);
        return response;
      }
      case "POST password":
        return signedIn(auth.changePassword(user, await body()), stays);
      case "POST email":
        return signedIn(auth.changeEmail(user, await body()), stays);
      case "POST twofactor/:id": {
        const input = await body();
        if (path[2] === "start") return NextResponse.json(await auth.startTwoFactor(user, input));
        if (path[2] === "confirm") return NextResponse.json(auth.confirmTwoFactor(user, input.code));
        if (path[2] === "off") return signedIn(auth.stopTwoFactor(user, input.password));
        if (path[2] === "reset") {
          auth.adminStopTwoFactor(user, String(input.userId));
          return NextResponse.json({ ok: true });
        }
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      // Text messages for sign-in codes, for the whole hub. Admin only.
      case "GET sms":
        admin();
        return NextResponse.json(twoFactor.smsSettings());
      case "PUT sms": {
        admin();
        const saved = twoFactor.saveSms(await body());
        auth.audit(user, "text messages set up", saved.from);
        return NextResponse.json(saved);
      }
      case "DELETE sms":
        admin();
        twoFactor.clearSms();
        auth.audit(user, "text messages switched off");
        return NextResponse.json({ ok: true });
      case "POST sms-test": {
        admin();
        const to = twoFactor.cleanPhone((await body()).to);
        await twoFactor.sendSms(to, "This is a test from Ripple. Text messages are working.");
        return NextResponse.json({ ok: true, to });
      }
      case "POST workspaces/:id":
        return NextResponse.json(auth.renameWorkspace(user, path[2], (await body()).name));
      // Deleting a workspace: the admin has typed "Delete <name>". Its data goes with it.
      case "DELETE workspaces/:id": {
        const gone = auth.deleteWorkspace(user, path[2], (await body()).confirm);
        demos.eraseWorkspace(path[2]);
        return NextResponse.json({ ok: true, ...gone });
      }
      case "POST users/:id": {
        const input = await body();
        if (input.role !== undefined) return NextResponse.json(auth.setRole(user, path[2], input.role));
        return NextResponse.json(auth.adminChangeEmail(user, path[2], input.email));
      }
      case "POST resets": {
        const made = auth.createReset(user, String((await body()).userId));
        return NextResponse.json({ ...made, ...(await emailed(() => mail.resetEmail(made.email, made.token, 24))) });
      }
      // Email sending for the whole hub (invites and reset links). Admin only.
      case "GET mail":
        admin();
        return NextResponse.json(mail.mailSettings());
      case "PUT mail": {
        admin();
        const saved = mail.saveMail(await body());
        auth.audit(user, "email sending set up", `${saved.provider}, from ${saved.from}`);
        return NextResponse.json(saved);
      }
      case "DELETE mail":
        admin();
        mail.clearMail();
        auth.audit(user, "email sending switched off");
        return NextResponse.json({ ok: true });
      case "POST mail-test":
        admin();
        await mail.testEmail(user.email);
        return NextResponse.json({ ok: true, to: user.email });
      case "GET team":
        return NextResponse.json({ ...auth.team(user), presets: demos.presets() });
      case "GET health":
        admin();
        return NextResponse.json(healthOverview());
      // Backups (lib/backup.ts). Admin only.
      case "GET backup":
        admin();
        return NextResponse.json(backup.backupOverview());
      case "POST backup": {
        admin();
        const made = await backup.runBackup();
        auth.audit(user, "backup made", made.error ? `failed: ${made.error}` : `${made.file}${made.offsite ? (made.offsite.ok ? `, copied to ${made.offsite.bucket}` : `, copy to ${made.offsite.bucket} failed`) : ""}`);
        return NextResponse.json(backup.backupOverview());
      }
      case "PUT backup":
        admin();
        backup.saveBackupSettings(await body());
        auth.audit(user, "backup bucket changed");
        return NextResponse.json(backup.backupOverview());
      case "GET backup-file": {
        admin();
        const file = backup.backupPath(new URL(request.url).searchParams.get("file") ?? "");
        if (!file) return NextResponse.json({ error: "No such backup." }, { status: 404 });
        auth.audit(user, "backup downloaded", file.split("/").pop());
        return new NextResponse(new Uint8Array(await fs.promises.readFile(file)), { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${file.split("/").pop()}"`, "Cache-Control": "no-store" } });
      }
      // The public trial link: one link, a private workspace for each visitor. Admin only, except making an account from a trial.
      case "GET trial":
        return NextResponse.json(auth.trialOverview(user));
      case "PUT trial":
        return NextResponse.json(auth.saveTrial(user, await body()));
      case "POST trial/:id": {
        const input = await body();
        if (input.action === "lift") auth.liftTrialLimits(user, path[2]);
        else if (input.action === "delete") demos.deleteTrial(user, path[2]);
        else throw new Error("Unknown action.");
        return NextResponse.json({ ok: true });
      }
      case "POST claim":
        return signedIn(auth.claimTrial(user, await body()));
      case "POST demos":
        return NextResponse.json(demos.createDemo(user, await body()));
      case "POST demos/:id": {
        const input = await body();
        if (input.action === "link") return NextResponse.json(auth.setShare(user, path[2], input.days));
        if (input.action === "revoke") auth.revokeShare(user, path[2]);
        else if (input.action === "lock" || input.action === "unlock") auth.lockDemo(user, path[2], input.action === "lock");
        else if (input.action === "reset") demos.resetDemo(user, path[2]);
        else throw new Error("Unknown action.");
        return NextResponse.json({ ok: true });
      }
      case "DELETE demos/:id":
        demos.deleteDemo(user, path[2]);
        return NextResponse.json({ ok: true });
      case "POST invites": {
        const made = auth.invite(user, await body());
        return NextResponse.json({ ...made, ...(await emailed(() => mail.inviteEmail(made.email, made.token, made.workspace, user.email))) });
      }
      case "DELETE invites/:id":
        auth.revokeInvite(user, path[2]);
        return NextResponse.json({ ok: true });
      case "DELETE users/:id":
        auth.removeUser(user, path[2]);
        return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

// The browser extension has no session, only its workspace's pairing key (lib/browser.ts). It calls
// from its own origin, so these answers carry the headers that let a browser read them.
const EXT_HEADERS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, range, x-ripple-key", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Expose-Headers": "Content-Range, Content-Length", "Access-Control-Max-Age": "600" };
async function extRoute(request: Request, path: string[]): Promise<Response> {
  if (request.method === "OPTIONS") return new NextResponse(null, { status: 204 });
    const key = browser.splitKey(new URL(request.url).searchParams.get("key") ?? request.headers.get("x-ripple-key") ?? "");
    const known = key && !PUBLIC_DEMO && auth.workspaceIds().includes(key.workspace);
    if (!key || !known) return NextResponse.json({ error: "This pairing code is not recognised. Copy it again from Connections in Ripple." }, { status: 401 });
    return withWorkspace(key.workspace, async () => {
      if (!browser.keyMatches(key.secret)) return NextResponse.json({ error: "This pairing code is not recognised. Copy it again from Connections in Ripple." }, { status: 401 });
      if (request.method === "GET" && path[1] === "next") {
        const job = browser.nextBrowserJob();
        const item = job?.mediaId ? media.getMedia(job.mediaId) : null;
        if (job?.mediaId && !item) { await posts.finishBrowserJob(job.id, { ok: false, error: "The video was deleted from the library before it could be posted." }); return NextResponse.json({ job: null }); }
        return NextResponse.json({ job: job ? { id: job.id, channel: job.channel, title: job.title, text: job.text, privacy: job.privacy, aiMade: job.aiMade, auto: browser.browserSettings().auto, file: item ? { name: `${item.name.replace(/[^\w .-]/g, "").slice(0, 60) || "video"}.${item.type.split("/")[1] === "quicktime" ? "mov" : item.type.split("/")[1]}`, type: item.type, size: item.size } : null } : null });
      }
      if (request.method === "GET" && path[1] === "media" && path[2]) {
        const job = browser.getBrowserJob(path[2]);
        const found = job?.mediaId ? media.mediaPath(job.mediaId) : null;
        if (!found) return NextResponse.json({ error: "Not found" }, { status: 404 });
        return fileResponse(request, found.file, found.item.type, "private, no-store");
      }
      if (request.method === "POST" && path[1] === "done") {
        const input = await request.json().catch(() => ({}));
        const done = await posts.finishBrowserJob(String(input.id ?? ""), { ok: input.ok === true, url: typeof input.url === "string" ? input.url : undefined, id: typeof input.videoId === "string" ? input.videoId : undefined, error: typeof input.error === "string" ? input.error : undefined });
        return NextResponse.json({ ok: Boolean(done) });
      }
      // The side panel: what is waiting, and Crest. The pairing code is shown to owners only, so the panel acts as one.
      const asOwner: Ripple = (verb, to, payload) =>
        handle(new Request(new URL(`/api/${to}`, request.url), { method: verb, headers: { "Content-Type": "application/json" }, body: verb === "GET" || payload === undefined ? undefined : JSON.stringify(payload) }), { params: Promise.resolve({ path: to.split("?")[0].split("/").filter(Boolean).map(decodeURIComponent) }) }, null);
      if (request.method === "GET" && path[1] === "status") {
        const settings = browser.browserSettings();
        const recent = posts.listPosts().slice(0, 6).map((p: any) => ({ id: p.id, title: String(p.title || p.text || "Untitled").slice(0, 80), status: p.status, when: p.scheduledAt ?? p.createdAt ?? null }));
        return NextResponse.json({ channels: settings.channels, auto: settings.auto, waiting: browser.listBrowserJobs().map((j) => ({ id: j.id, channel: j.channel, title: j.title || j.text.slice(0, 80), started: Boolean(j.takenAt) })), recent, crest: hasLLM() });
      }
      if (request.method === "POST" && path[1] === "chat") {
        const input = JSON.parse((await request.text()).slice(0, 14_000_000) || "{}");
        const sent: any[] = Array.isArray(input.messages) ? input.messages.slice(-30) : [];
        const messages: { role: string; content: string; images?: unknown }[] = sent.map((m: any, n: number) => ({ role: m?.role === "assistant" ? "assistant" : "user", content: String(m?.content ?? "").slice(0, 40_000), ...(n === sent.length - 1 && Array.isArray(m?.images) ? { images: m.images } : {}) }));
        const page = String(input.page ?? "").slice(0, 2000).trim();
        const last = messages.at(-1);
        if (!last || last.role !== "user" || (!last.content.trim() && !last.images)) return NextResponse.json({ error: "Type a question first." }, { status: 400 });
        if (page) last.content = `${last.content}\n\n(For context, this is the page I have open in my browser right now. Use it when my question is about "this page" or "this video".)\n${page}`;
        try {
          const answer = await chat(messages, "", "", String(input.lang ?? ""), request.signal, asOwner, "extension");
          return NextResponse.json({ reply: answer.reply, followups: answer.followups ?? [], actions: (answer.actions ?? []).map((a: any) => ({ summary: a.summary, href: a.href })), confirms: answer.confirms ?? [] });
        } catch (error) {
          return NextResponse.json({ error: llmError(error) }, { status: 400 });
        }
      }
      if (request.method === "POST" && path[1] === "confirm" && path[2]) {
        const input = await request.json().catch(() => ({}));
        try {
          const done = await confirmAction(path[2], "extension", input.accept !== false, asOwner);
          return NextResponse.json({ ok: true, declined: Boolean(done.declined), summary: done.summary });
        } catch (error) {
          return NextResponse.json({ error: llmError(error) }, { status: 400 });
        }
      }
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    });
}
async function ext(request: Request, path: string[]) {
  const out = await extRoute(request, path);
  for (const [k, v] of Object.entries(EXT_HEADERS)) out.headers.set(k, v);
  return out;
}
async function options(request: Request, ctx: Ctx) {
  const path = (await ctx.params).path;
  return path[0] === "ext" ? ext(request, path) : new NextResponse(null, { status: 405 });
}

async function respond(request: Request, ctx: Ctx) {
  posts.ensureScheduler();
  insights.ensureInsights();
  replies.ensureReplies();
  demos.ensureTrialSweep();
  backup.ensureBackups();
  ensureMemoryWatch();
  resumeJobs();
  const path = (await ctx.params).path;
  // Slack's Events API: a signed request per mention or direct message, answered by Crest.
  if (path[0] === "slack" && path[1] === "events" && request.method === "POST") {
    if (PUBLIC_DEMO) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const raw = await request.text();
    const out = await slackEvent(raw.slice(0, 500_000), request.headers, async (question) => (await chat([{ role: "user", content: question }], "", "slack")).reply);
    return NextResponse.json(out.body, { status: out.status });
  }
  if (path[0] === "ext") return ext(request, path);
  if (crossSite(request)) return NextResponse.json({ error: "Cross-site request refused." }, { status: 403 });
  const address = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  // A signed, expiring link to one library file, for networks that fetch a picture by address.
  if (path[0] === "public-media" && request.method === "GET" && path[1]) {
    const found = PUBLIC_DEMO ? null : media.readPublicMedia(path[1]);
    if (!found) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return new NextResponse(new Uint8Array(found.bytes), { headers: { "Content-Type": found.item.type, "Content-Length": String(found.bytes.length), "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=600" } });
  }
  // The file TikTok asks a site to show to prove who runs it. Only the exact file saved on a TikTok connection is answered.
  if (path[0] === "site-file" && request.method === "GET" && path[1]) {
    for (const workspace of PUBLIC_DEMO ? [] : auth.workspaceIds()) {
      const text = withWorkspace(workspace, () => (connectionSetting("tiktok", "verifyName")?.trim() === path[1] ? connectionSetting("tiktok", "verifyText")?.trim() : ""));
      if (text) return new NextResponse(text, { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
    }
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (PUBLIC_DEMO || !auth.AUTH) {
    if (path[0] === "auth") return NextResponse.json(path[1] === "state" ? { auth: false } : { error: "Not found" }, { status: path[1] === "state" ? 200 : 404 });
    if (!PUBLIC_DEMO) return run(request, ctx);
  } else {
    const user = auth.userFromCookie(cookieOf(request, auth.AUTH_COOKIE));
    if (overLimit(user?.id ?? `ip:${address}`, user ? undefined : 120)) return NextResponse.json({ error: "Too many requests. Slow down and try again in a minute." }, { status: 429 });
    if (path[0] === "auth") return authRoute(request, path, user);
    if (!user) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
    return withWorkspace(auth.environmentOf(user), () => run(request, ctx, user));
  }
  const cookie = cookieOf(request, SESSION_COOKIE);
  const sid = validSid(cookie) ?? newSid();
  const response = await withSession(sid, () => run(request, ctx));
  if (sid !== cookie) response.cookies.set(SESSION_COOKIE, sid, { httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 60 * 60 * 24 * 30 });
  return response;
}

export { respond as GET, respond as POST, respond as PUT, respond as DELETE, options as OPTIONS };
