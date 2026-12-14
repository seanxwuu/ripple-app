import crypto from "node:crypto";
import { viaBrowser } from "./browser";
import * as store from "./store";
import { connected, saveAuthorization, setting } from "./connections";
import { oauth1Header } from "./oauth1";
import { PLATFORMS, PLATFORM_NAMES, type Platform, type Profile } from "./brand";

// Posting to the five platforms through their official APIs, reading each
// post's numbers back, and reading and answering its comments.
//
//   YouTube    Google sign-in (OAuth 2). A tall video up to three minutes is a Short.
//   TikTok     TikTok sign-in (OAuth 2), Content Posting API. Until TikTok has audited
//              the app, it only lets posts go out as private.
//   Instagram  Meta Graph API with a Page token: Reels, fetched from this hub's public address.
//   Facebook   Meta Graph API with the same token: Page videos, pictures and text.
//   X          OAuth 1.0a with the four keys from the developer portal.
//
// Every address can be pointed at a stand-in server through an environment
// variable, which is how this is tested without touching real accounts.

const env = (name: string, fallback: string) => (process.env[name] || fallback).replace(/\/+$/, "");
const X_API = env("X_API_BASE", "https://api.x.com");
const X_UPLOAD = env("X_UPLOAD_BASE", "https://upload.twitter.com");
const GRAPH = env("META_GRAPH_BASE", "https://graph.facebook.com/v21.0");
const GOOGLE_AUTH = env("GOOGLE_AUTH_BASE", "https://accounts.google.com");
const GOOGLE_TOKEN = env("GOOGLE_TOKEN_BASE", "https://oauth2.googleapis.com");
const YT_API = env("YOUTUBE_API_BASE", "https://www.googleapis.com");
const TT_AUTH = env("TIKTOK_AUTH_BASE", "https://www.tiktok.com");
const TT_API = env("TIKTOK_API_BASE", "https://open.tiktokapis.com");

export type Channel = Platform;
export const CHANNELS: Channel[] = [...PLATFORMS];
export const CHANNEL_NAMES = PLATFORM_NAMES;
/** The longest caption each platform takes. YouTube's is the description; its title has its own limit. */
export const LIMITS: Record<Channel, number> = { tiktok: 2200, instagram: 2200, youtube: 5000, facebook: 5000, x: 280 };
export const YOUTUBE_TITLE = 100;
const X_LINK_LENGTH = 23; // X counts every link as 23 characters

/** The public address of this server, for the address a sign-in sends people back to. */
export function siteOrigin(request: Request) {
  if (process.env.SITE_ADDRESS) return `https://${process.env.SITE_ADDRESS}`;
  const proto = request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol.replace(":", "");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
  return `${proto}://${host}`;
}

// ---------- Signing in: YouTube and TikTok ----------

export type OAuthPlatform = "youtube" | "tiktok";
export const oauthRedirect = (origin: string, platform: OAuthPlatform) => `${origin}/api/oauth/${platform}`;
const YT_SCOPES = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl";
const TT_SCOPES = "user.info.basic,video.publish,video.list";

export function oauthStart(platform: OAuthPlatform, origin: string): string {
  const clientId = setting(platform, "clientId");
  if (!clientId || !setting(platform, "clientSecret")) throw new Error(`Save the ${CHANNEL_NAMES[platform].split(" ")[0]} app's keys first.`);
  const state = crypto.randomBytes(24).toString("base64url");
  store.write(`oauth-${platform}`, { state, expiresAt: Date.now() + 10 * 60_000 });
  const redirect_uri = oauthRedirect(origin, platform);
  if (platform === "youtube") return `${GOOGLE_AUTH}/o/oauth2/v2/auth?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri, state, scope: YT_SCOPES, access_type: "offline", prompt: "consent", include_granted_scopes: "true" })}`;
  return `${TT_AUTH}/v2/auth/authorize/?${new URLSearchParams({ response_type: "code", client_key: clientId, redirect_uri, state, scope: TT_SCOPES })}`;
}

const expiry = (seconds: unknown, fallback: number) => new Date(Date.now() + (Number(seconds) || fallback) * 1000).toISOString();

async function tokenCall(platform: OAuthPlatform, params: Record<string, string>) {
  const keys: Record<string, string> = platform === "youtube" ? { client_id: setting("youtube", "clientId")!, client_secret: setting("youtube", "clientSecret")! } : { client_key: setting("tiktok", "clientId")!, client_secret: setting("tiktok", "clientSecret")! };
  const res = await fetch(platform === "youtube" ? `${GOOGLE_TOKEN}/token` : `${TT_API}/v2/oauth/token/`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...keys, ...params }), signal: AbortSignal.timeout(30_000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(String(data.error_description || data.error?.message || data.error || `answered ${res.status}`));
  return data;
}

export async function oauthFinish(platform: OAuthPlatform, origin: string, query: URLSearchParams) {
  const name = platform === "youtube" ? "Google" : "TikTok";
  const pending = store.read<{ state: string; expiresAt: number } | null>(`oauth-${platform}`, null);
  store.remove(`oauth-${platform}`);
  if (query.get("error")) throw new Error(`${name} did not authorize: ${query.get("error_description") || query.get("error")}`);
  const state = query.get("state") ?? "";
  if (!pending || pending.expiresAt < Date.now() || pending.state.length !== state.length || !crypto.timingSafeEqual(Buffer.from(pending.state), Buffer.from(state))) throw new Error(`That ${name} sign-in link expired. Start again from Connections.`);
  const token = await tokenCall(platform, { grant_type: "authorization_code", code: query.get("code") ?? "", redirect_uri: oauthRedirect(origin, platform) }).catch((error) => { throw new Error(`${name} refused the sign-in: ${error.message}`); });
  if (platform === "youtube") {
    if (!token.refresh_token && !setting("youtube", "refreshToken")) throw new Error("Google did not hand over a long-lived key. Remove Ripple under myaccount.google.com → Security → Third-party access, then sign in again.");
    saveAuthorization("youtube", { accessToken: token.access_token, ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}), tokenExpiresAt: expiry(token.expires_in, 3600), scope: String(token.scope ?? "") });
    const me = await youtube("GET", "/youtube/v3/channels?part=snippet&mine=true");
    const channel = me.items?.[0];
    if (!channel) throw new Error("That Google account has no YouTube channel. Create one on YouTube, then sign in again.");
    saveAuthorization("youtube", { accountName: String(channel.snippet?.title ?? ""), accountId: String(channel.id ?? "") });
    return { name: channel.snippet?.title || "your channel" };
  }
  saveAuthorization("tiktok", { accessToken: token.access_token, refreshToken: String(token.refresh_token ?? ""), tokenExpiresAt: expiry(token.expires_in, 86400), expiresAt: expiry(token.refresh_expires_in, 365 * 86400), accountId: String(token.open_id ?? ""), scope: String(token.scope ?? "") });
  const me = await tiktok("GET", "/v2/user/info/?fields=open_id,display_name").catch(() => null);
  const display = String(me?.data?.user?.display_name ?? "");
  if (display) saveAuthorization("tiktok", { accountName: display });
  return { name: display || "your account" };
}

/** A working access key, renewed quietly when the old one is about to run out. */
const renewing = new Map<string, Promise<string>>();
async function accessToken(platform: OAuthPlatform): Promise<string> {
  const name = platform === "youtube" ? "YouTube" : "TikTok";
  const token = setting(platform, "accessToken");
  const refresh = setting(platform, "refreshToken");
  if (!token && !refresh) throw new Error(`${name} is not signed in. Press Sign in on its card in Connections.`);
  const until = Date.parse(setting(platform, "tokenExpiresAt") ?? "");
  if (token && (!Number.isFinite(until) || until - Date.now() > 120_000)) return token;
  if (!refresh) throw new Error(`The ${name} sign-in has run out. Sign in again in Connections.`);
  const key = `${platform}\n${refresh}`;
  let going = renewing.get(key);
  if (!going) {
    going = tokenCall(platform, { grant_type: "refresh_token", refresh_token: refresh })
      .then((fresh) => {
        saveAuthorization(platform, { accessToken: fresh.access_token, tokenExpiresAt: expiry(fresh.expires_in, platform === "youtube" ? 3600 : 86400), ...(fresh.refresh_token ? { refreshToken: String(fresh.refresh_token) } : {}) });
        return fresh.access_token as string;
      })
      .catch((error) => { throw new Error(`The ${name} sign-in has run out (${error.message}). Sign in again in Connections.`); })
      .finally(() => renewing.delete(key));
    renewing.set(key, going);
  }
  return going;
}

async function youtube(method: string, path: string, body?: unknown) {
  const res = await fetch(`${YT_API}${path}`, { method, headers: { Authorization: `Bearer ${await accessToken("youtube")}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = data.error?.errors?.[0]?.reason;
    throw new Error(`YouTube answered ${res.status}: ${data.error?.message || "request failed"}${reason === "quotaExceeded" ? " The Google project has used its daily YouTube quota; it resets at midnight Pacific time." : ""}`);
  }
  return data;
}

async function tiktok(method: string, path: string, body?: unknown) {
  const res = await fetch(`${TT_API}${path}`, { method, headers: { Authorization: `Bearer ${await accessToken("tiktok")}`, ...(body ? { "Content-Type": "application/json; charset=UTF-8" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000) });
  const data = await res.json().catch(() => ({}));
  const code = data.error?.code;
  if (!res.ok || (code && code !== "ok")) {
    const hint = code === "unaudited_client_can_only_post_to_private_accounts" ? " Until TikTok has audited the app, it only posts for accounts set to private. Set the TikTok account to private, or submit the app for audit." : code === "scope_not_authorized" ? " Sign in to TikTok again in Connections and approve every permission." : code === "spam_risk_too_many_posts" ? " TikTok's daily limit for posts through an app was reached." : "";
    throw new Error(`TikTok answered ${res.status}: ${data.error?.message || code || "request failed"}.${hint}`);
  }
  return data;
}

// ---------- X request signing (OAuth 1.0a, HMAC-SHA1) ----------

const xKeys = () => ({ consumerKey: setting("x", "apiKey")!, consumerSecret: setting("x", "apiSecret")!, token: setting("x", "accessToken")!, tokenSecret: setting("x", "accessSecret")! });

async function xCall(method: string, path: string, body?: unknown) {
  const url = `${X_API}${path}`;
  const res = await fetch(url, { method, headers: { Authorization: oauth1Header(method, url, xKeys()), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.detail || data.title || data.errors?.[0]?.message || "request failed";
    throw new Error(`X answered ${res.status}: ${detail}${res.status === 403 ? " Check the app has Read and Write permission and that your plan allows this." : res.status === 429 ? " X's limit for this plan was reached; it resets on its own." : ""}`);
  }
  return data;
}

// ---------- Meta ----------

async function graph(path: string, params: Record<string, string>) {
  const res = await fetch(`${GRAPH}${path}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...params, access_token: setting("meta")! }), signal: AbortSignal.timeout(180_000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(`Meta answered ${res.status}: ${data.error?.message || "request failed"}`);
  return data;
}
async function graphGet(path: string) {
  const res = await fetch(`${GRAPH}${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(setting("meta")!)}`, { signal: AbortSignal.timeout(30_000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(`Meta answered ${res.status}: ${data.error?.message || "request failed"}`);
  return data;
}

// ---------- Which platforms can be posted to ----------

/** A picture or video to go out with a post, and a public address for it for the platforms that fetch by address. */
export type PostMedia = { kind: "image" | "video"; type: string; bytes: Buffer; publicUrl?: string; seconds?: number };
const signedIn = (platform: OAuthPlatform) => connected(platform) && Boolean(setting(platform, "accessToken") || setting(platform, "refreshToken"));
export const channelReady = (channel: Channel) =>
  channel === "facebook" ? connected("meta") : channel === "instagram" ? connected("meta") && Boolean(setting("meta", "instagramId")) : channel === "x" ? connected("x") : signedIn(channel);
/** Whether a post can go to this platform: through its API, or through the browser extension where that is switched on. */
export const canPost = (channel: Channel) => viaBrowser(channel) || channelReady(channel);
/** Why a platform can't be posted to yet, in words, or nothing when it can. */
export function channelBlocker(channel: Channel): string {
  if (canPost(channel)) return "";
  if (channel === "instagram" && connected("meta")) return "Add the Instagram account ID to the Facebook and Instagram connection.";
  if ((channel === "youtube" || channel === "tiktok") && connected(channel)) return `Press Sign in on the ${channel === "youtube" ? "YouTube" : "TikTok"} card in Connections.`;
  return `Connect ${channel === "facebook" || channel === "instagram" ? "Facebook and Instagram" : CHANNEL_NAMES[channel].split(" ")[0]} in Connections.`;
}
/** The account a platform posts as, where it is known. */
export const channelAccount = (channel: Channel) => (channel === "youtube" || channel === "tiktok" ? setting(channel, "accountName") ?? "" : "");

export function xLength(text: string) {
  return [...text.replace(/https?:\/\/\S+/g, "x".repeat(X_LINK_LENGTH))].length;
}

// ---------- Posting ----------

/** X takes pictures in one request and videos in pieces, then waits while it processes them. */
async function xMedia(media: PostMedia) {
  const signed = (method: string, url: string) => ({ Authorization: oauth1Header(method, url, xKeys()) });
  const read = async (res: Response, what: string) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`X refused the ${media.kind} (${what}, ${res.status}): ${data.errors?.[0]?.message || data.error || "request failed"}`);
    return data;
  };
  const root = `${X_UPLOAD}/1.1/media/upload.json`;
  if (media.kind === "image") {
    if (media.bytes.length > 5 * 1024 * 1024) throw new Error("X takes pictures up to 5 MB. Use a smaller one for X.");
    const form = new FormData();
    form.set("media", new Blob([new Uint8Array(media.bytes)], { type: media.type }));
    return (await read(await fetch(root, { method: "POST", headers: signed("POST", root), body: form }), "upload")).media_id_string as string;
  }
  const init = `${root}?command=INIT&total_bytes=${media.bytes.length}&media_type=${encodeURIComponent(media.type)}&media_category=tweet_video`;
  const id = (await read(await fetch(init, { method: "POST", headers: signed("POST", init) }), "start")).media_id_string as string;
  const CHUNK = 4 * 1024 * 1024;
  for (let i = 0; i * CHUNK < media.bytes.length; i++) {
    const url = `${root}?command=APPEND&media_id=${id}&segment_index=${i}`;
    const form = new FormData();
    form.set("media", new Blob([new Uint8Array(media.bytes.subarray(i * CHUNK, (i + 1) * CHUNK))]));
    const res = await fetch(url, { method: "POST", headers: signed("POST", url), body: form });
    if (!res.ok) throw new Error(`X refused part of the video (${res.status}).`);
  }
  const fin = `${root}?command=FINALIZE&media_id=${id}`;
  let info = (await read(await fetch(fin, { method: "POST", headers: signed("POST", fin) }), "finish")).processing_info;
  for (let tries = 0; info && info.state !== "succeeded"; tries++) {
    if (info.state === "failed" || tries > 60) throw new Error(`X could not process the video${info.error?.message ? `: ${info.error.message}` : "."}`);
    await new Promise((r) => setTimeout(r, Math.min((info.check_after_secs ?? 3) * 1000, 10_000)));
    const status = `${root}?command=STATUS&media_id=${id}`;
    info = (await read(await fetch(status, { headers: signed("GET", status) }), "status")).processing_info;
  }
  return id;
}

const POLL = () => Number(process.env.HUB_POLL_MS) || 5000;

async function publishMeta(channel: "facebook" | "instagram", post: Outgoing): Promise<Published> {
  const { text, media } = post;
  if (media && !media.publicUrl) throw new Error("Facebook and Instagram fetch the file from this hub's public address, which is not set. Set the site address under Admin, or the HUB_PUBLIC_URL setting.");
  if (channel === "facebook") {
    const page = setting("meta", "pageId")!;
    const out = media ? (media.kind === "image" ? await graph(`/${page}/photos`, { url: media.publicUrl!, caption: text }) : await graph(`/${page}/videos`, { file_url: media.publicUrl!, description: text, ...(post.title ? { title: post.title } : {}) })) : await graph(`/${page}/feed`, { message: text });
    const id = String(out.post_id || out.id || "");
    return { id, url: id ? `https://www.facebook.com/${id}` : "" };
  }
  if (!media) throw new Error("Instagram posts need a video or picture.");
  if (media.kind === "image" && media.type !== "image/jpeg") throw new Error("Instagram only takes JPEG pictures.");
  const ig = setting("meta", "instagramId")!;
  const caption = text.slice(0, LIMITS.instagram);
  const made = await graph(`/${ig}/media`, media.kind === "image" ? { image_url: media.publicUrl!, caption } : { media_type: "REELS", video_url: media.publicUrl!, caption, share_to_feed: "true" });
  if (media.kind === "video") {
    for (let tries = 0; ; tries++) {
      const state = (await graphGet(`/${made.id}?fields=status_code,status`).catch(() => ({}))) as { status_code?: string; status?: string };
      if (state.status_code === "FINISHED") break;
      if (state.status_code === "ERROR" || tries > 90) throw new Error(`Instagram could not process the video${state.status ? ` (${state.status})` : ""}. Reels are MP4 videos between 3 seconds and 15 minutes, tall or square.`);
      await new Promise((r) => setTimeout(r, POLL()));
    }
  }
  const out = await graph(`/${ig}/media_publish`, { creation_id: String(made.id) });
  const id = String(out.id ?? "");
  const link = id ? ((await graphGet(`/${id}?fields=permalink`).catch(() => ({}))) as { permalink?: string }).permalink : "";
  return { id, url: link || "https://www.instagram.com/" };
}

/** YouTube: say what the video is, get an upload address, send the file. A tall video up to three minutes becomes a Short on its own. */
async function publishYouTube(post: Outgoing): Promise<Published> {
  const { media } = post;
  if (!media || media.kind !== "video") throw new Error("YouTube needs a video.");
  const title = (post.title?.trim() || post.text.split("\n")[0] || "New video").replace(/[<>]/g, "").slice(0, YOUTUBE_TITLE);
  const tags = [...post.text.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]).slice(0, 15);
  const start = await fetch(`${YT_API}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken("youtube")}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": media.type, "X-Upload-Content-Length": String(media.bytes.length) },
    body: JSON.stringify({ snippet: { title, description: post.text.replace(/[<>]/g, "").slice(0, LIMITS.youtube), tags, categoryId: process.env.YOUTUBE_CATEGORY || "22" }, status: { privacyStatus: post.privacy, selfDeclaredMadeForKids: false } }),
    signal: AbortSignal.timeout(60_000),
  });
  const where = start.headers.get("location");
  if (!start.ok || !where) {
    const data = await start.json().catch(() => ({}));
    const reason = data.error?.errors?.[0]?.reason;
    throw new Error(`YouTube would not start the upload (${start.status}): ${data.error?.message || "no upload address returned"}${reason === "quotaExceeded" ? " The Google project has used its daily YouTube quota (an upload costs 1,600 of the default 10,000 units)." : reason === "youtubeSignupRequired" ? " The Google account has no YouTube channel yet." : ""}`);
  }
  const put = await fetch(where, { method: "PUT", headers: { "Content-Type": media.type, "Content-Length": String(media.bytes.length) }, body: new Uint8Array(media.bytes), signal: AbortSignal.timeout(15 * 60_000) });
  const data = await put.json().catch(() => ({}));
  if (!put.ok || !data.id) throw new Error(`YouTube refused the video (${put.status}): ${data.error?.message || "upload failed"}`);
  const short = (media.seconds ?? 0) > 0 && (media.seconds ?? 0) <= 180;
  return { id: String(data.id), url: short ? `https://www.youtube.com/shorts/${data.id}` : `https://www.youtube.com/watch?v=${data.id}`, note: data.status?.privacyStatus && data.status.privacyStatus !== post.privacy ? `YouTube set this video to ${data.status.privacyStatus}. Projects that Google has not verified can only upload private videos.` : undefined };
}

/** TikTok: ask what the account allows, send the file in pieces, then wait for TikTok to publish it. */
async function publishTikTok(post: Outgoing): Promise<Published> {
  const { media } = post;
  if (!media || media.kind !== "video") throw new Error("TikTok needs a video.");
  const creator = (await tiktok("POST", "/v2/post/publish/creator_info/query/", {})).data ?? {};
  const options: string[] = Array.isArray(creator.privacy_level_options) ? creator.privacy_level_options : [];
  const wanted = post.privacy === "public" ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY";
  const level = options.includes(wanted) ? wanted : options.includes("SELF_ONLY") ? "SELF_ONLY" : options[0] ?? "SELF_ONLY";
  if (creator.max_video_post_duration_sec && media.seconds && media.seconds > creator.max_video_post_duration_sec) throw new Error(`This TikTok account takes videos up to ${creator.max_video_post_duration_sec} seconds; this one is ${Math.round(media.seconds)}.`);
  const size = media.bytes.length;
  const CHUNK = 10 * 1024 * 1024;
  const chunkSize = size <= CHUNK ? size : CHUNK;
  const count = size <= CHUNK ? 1 : Math.floor(size / CHUNK); // the last piece carries what is left over
  const init = (await tiktok("POST", "/v2/post/publish/video/init/", {
    post_info: { title: post.text.slice(0, LIMITS.tiktok), privacy_level: level, disable_comment: Boolean(creator.comment_disabled), disable_duet: Boolean(creator.duet_disabled), disable_stitch: Boolean(creator.stitch_disabled), is_aigc: post.aiMade },
    source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunkSize, total_chunk_count: count },
  })).data ?? {};
  if (!init.publish_id || !init.upload_url) throw new Error("TikTok did not give an upload address.");
  for (let i = 0; i < count; i++) {
    const from = i * chunkSize;
    const to = i === count - 1 ? size : from + chunkSize;
    const put = await fetch(init.upload_url, { method: "PUT", headers: { "Content-Type": media.type, "Content-Length": String(to - from), "Content-Range": `bytes ${from}-${to - 1}/${size}` }, body: new Uint8Array(media.bytes.subarray(from, to)), signal: AbortSignal.timeout(10 * 60_000) });
    if (!put.ok) throw new Error(`TikTok refused part of the video (${put.status}).`);
  }
  let id = "";
  for (let tries = 0; ; tries++) {
    const state = (await tiktok("POST", "/v2/post/publish/status/fetch/", { publish_id: init.publish_id })).data ?? {};
    if (state.status === "PUBLISH_COMPLETE") {
      id = String(state.publicaly_available_post_id?.[0] ?? state.publicly_available_post_id?.[0] ?? "");
      break;
    }
    if (state.status === "FAILED") throw new Error(`TikTok could not publish the video: ${String(state.fail_reason || "no reason given").replace(/_/g, " ")}.`);
    if (tries > 90) throw new Error("TikTok was still processing the video after several minutes. Check the TikTok app before trying again, so it does not go out twice.");
    await new Promise((r) => setTimeout(r, POLL()));
  }
  const handle = String(creator.creator_username ?? "");
  return {
    // A private post has no public id; the publish id is kept so its numbers can be found later.
    id: id || `publish:${init.publish_id}`,
    url: id && handle ? `https://www.tiktok.com/@${handle}/video/${id}` : handle ? `https://www.tiktok.com/@${handle}` : "https://www.tiktok.com/",
    note: level !== wanted ? "TikTok only allowed this as a private post. Apps it has not audited can only post privately; submit the app for audit in TikTok's developer portal to post publicly." : undefined,
  };
}

export type Outgoing = { text: string; title?: string; media?: PostMedia; privacy: Profile["privacy"]; /** Made with an AI tool, which TikTok asks apps to declare. */ aiMade?: boolean };
export type Published = { id: string; url: string; note?: string };

export async function publish(channel: Channel, post: Outgoing): Promise<Published> {
  if (!channelReady(channel)) throw new Error(`${CHANNEL_NAMES[channel]} is not connected. ${channelBlocker(channel)}`);
  if (channel === "facebook" || channel === "instagram") return publishMeta(channel, post);
  if (channel === "youtube") return publishYouTube(post);
  if (channel === "tiktok") return publishTikTok(post);
  const mediaId = post.media ? await xMedia(post.media) : undefined;
  const data = await xCall("POST", "/2/tweets", { text: post.text, ...(mediaId ? { media: { media_ids: [mediaId] } } : {}) });
  const id = String(data.data?.id ?? "");
  return { id, url: id ? `https://x.com/i/web/status/${id}` : "" };
}

export async function testChannel(channel: Channel): Promise<string> {
  if (channel === "facebook" || channel === "instagram") {
    const data = await graphGet(`/${setting("meta", "pageId")}?fields=name`).catch((error) => { throw new Error(`${error.message}. Check the Page access token and Page ID.`); });
    return `Token works for the Page "${data.name}".${setting("meta", "instagramId") ? " Reels go to the linked Instagram account." : " Add the Instagram account ID to post Reels too."}`;
  }
  if (channel === "x") {
    const me = await xCall("GET", "/2/users/me");
    return `Keys work. Posting as @${me.data?.username ?? "your account"}.`;
  }
  if (!signedIn(channel)) return "App keys saved. Now press Sign in.";
  if (channel === "youtube") {
    const me = await youtube("GET", "/youtube/v3/channels?part=snippet&mine=true");
    return `Signed in. Uploading to the channel "${me.items?.[0]?.snippet?.title ?? "your channel"}".`;
  }
  const creator = (await tiktok("POST", "/v2/post/publish/creator_info/query/", {})).data ?? {};
  const open = Array.isArray(creator.privacy_level_options) && creator.privacy_level_options.includes("PUBLIC_TO_EVERYONE");
  return `Signed in as ${creator.creator_nickname || creator.creator_username || "your account"}.${open ? "" : " TikTok is only allowing private posts for now, which is what it does until the app has passed its audit."}`;
}

// ---------- Reading the numbers back ----------
//
// What each platform reports for a post it published:
//   YouTube    GET /youtube/v3/videos?part=statistics&id=…
//   TikTok     POST /v2/video/query/ (needs the video.list permission)
//   X          GET /2/tweets/{id}?tweet.fields=public_metrics
//   Facebook   GET /{id}?fields=shares,reactions.summary,comments.summary and /{id}/insights or /{id}/video_insights
//   Instagram  GET /{id}?fields=like_count,comments_count and /{id}/insights
// A number the platform does not give is null, never a guess.

export type SocialStats = { likes: number | null; comments: number | null; shares: number | null; views: number | null };
export const STATS_SOURCE: Record<Channel, string> = { tiktok: "TikTok API", instagram: "Meta Graph API", youtube: "YouTube Data API", facebook: "Meta Graph API", x: "X API" };
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** A TikTok post that went out private has no public id at first; this asks again once TikTok has one. */
export async function resolveTikTokId(id: string): Promise<string> {
  if (!id.startsWith("publish:")) return id;
  const state = (await tiktok("POST", "/v2/post/publish/status/fetch/", { publish_id: id.slice(8) })).data ?? {};
  const found = String(state.publicaly_available_post_id?.[0] ?? state.publicly_available_post_id?.[0] ?? "");
  return found || id;
}

export async function postStats(channel: Channel, id: string): Promise<SocialStats> {
  if (!id) throw new Error("The platform's id for this post was not kept, so its numbers can't be looked up.");
  if (!channelReady(channel)) throw new Error(`${CHANNEL_NAMES[channel]} is not connected.`);
  if (channel === "youtube") {
    const s = (await youtube("GET", `/youtube/v3/videos?part=statistics&id=${encodeURIComponent(id)}`)).items?.[0]?.statistics;
    if (!s) throw new Error("YouTube no longer has this video.");
    return { likes: count(s.likeCount), comments: count(s.commentCount), shares: null, views: count(s.viewCount) };
  }
  if (channel === "tiktok") {
    if (id.startsWith("publish:")) throw new Error("TikTok gives numbers for public posts only, and this one went out private.");
    const v = (await tiktok("POST", "/v2/video/query/?fields=id,like_count,comment_count,share_count,view_count", { filters: { video_ids: [id] } })).data?.videos?.[0];
    if (!v) throw new Error("TikTok no longer has this video.");
    return { likes: count(v.like_count), comments: count(v.comment_count), shares: count(v.share_count), views: count(v.view_count) };
  }
  if (channel === "x") {
    const m = (await xCall("GET", `/2/tweets/${encodeURIComponent(id)}?tweet.fields=public_metrics`)).data?.public_metrics ?? {};
    const reposts = count(m.retweet_count), quotes = count(m.quote_count);
    return { likes: count(m.like_count), comments: count(m.reply_count), shares: reposts == null && quotes == null ? null : (reposts ?? 0) + (quotes ?? 0), views: count(m.impression_count) };
  }
  if (channel === "facebook") {
    // A video's numbers hang off the video, a post's off the post; whichever answers is used.
    const d = await graphGet(`/${encodeURIComponent(id)}?fields=likes.summary(total_count).limit(0),comments.summary(total_count).limit(0)`);
    let views: number | null = null;
    for (const path of [`/${encodeURIComponent(id)}/video_insights?metric=total_video_views`, `/${encodeURIComponent(id)}/insights?metric=post_impressions`]) {
      const seen = await graphGet(path).catch(() => null);
      views = count(seen?.data?.[0]?.values?.[0]?.value);
      if (views != null) break;
    }
    return { likes: count(d.likes?.summary?.total_count), comments: count(d.comments?.summary?.total_count), shares: null, views };
  }
  const d = await graphGet(`/${encodeURIComponent(id)}?fields=like_count,comments_count`);
  let views: number | null = null;
  let shares: number | null = null;
  for (const metric of ["views", "reach"]) {
    const seen = await graphGet(`/${encodeURIComponent(id)}/insights?metric=${metric},shares`).catch(() => graphGet(`/${encodeURIComponent(id)}/insights?metric=${metric}`).catch(() => null));
    const value = (name: string) => count((seen?.data ?? []).find((m: any) => m.name === name)?.values?.[0]?.value);
    views = value(metric);
    shares = value("shares");
    if (views != null) break;
  }
  return { likes: count(d.like_count), comments: count(d.comments_count), shares, views };
}

// ---------- Comments: reading them and answering ----------
//
//   YouTube    GET commentThreads?videoId=…          answer: POST comments { parentId }
//   Instagram  GET /{media}/comments                 answer: POST /{comment}/replies
//   Facebook   GET /{post}/comments                  answer: POST /{comment}/comments
//   X          recent search on conversation_id      answer: POST /2/tweets { reply }
//   TikTok     has no comment API for apps, so its comments are answered in the TikTok app.

export type Comment = { id: string; author: string; text: string; at: string; /** Written by the account itself, so never something to answer. */ own?: boolean };
export const CAN_REPLY: Record<Channel, boolean> = { tiktok: false, instagram: true, youtube: true, facebook: true, x: true };

export async function postComments(channel: Channel, id: string): Promise<Comment[]> {
  if (!CAN_REPLY[channel] || !id || !channelReady(channel)) return [];
  const clean = (list: Comment[]) => list.filter((c) => c.id && c.text.trim()).slice(0, 100);
  if (channel === "youtube") {
    const mine = setting("youtube", "accountId");
    const d = await youtube("GET", `/youtube/v3/commentThreads?part=snippet&order=time&maxResults=50&textFormat=plainText&videoId=${encodeURIComponent(id)}`);
    return clean((d.items ?? []).map((t: any) => {
      const c = t.snippet?.topLevelComment;
      return { id: String(c?.id ?? ""), author: String(c?.snippet?.authorDisplayName ?? ""), text: String(c?.snippet?.textOriginal ?? c?.snippet?.textDisplay ?? ""), at: String(c?.snippet?.publishedAt ?? ""), own: Boolean(mine && c?.snippet?.authorChannelId?.value === mine) };
    }));
  }
  if (channel === "x") {
    // Recent search reaches back seven days, and needs an X plan that includes search.
    const d = await xCall("GET", `/2/tweets/search/recent?query=${encodeURIComponent(`conversation_id:${id} is:reply`)}&max_results=50&tweet.fields=created_at,author_id,in_reply_to_user_id&expansions=author_id&user.fields=username`);
    const names = new Map<string, string>((d.includes?.users ?? []).map((u: any) => [String(u.id), `@${u.username}`]));
    const me = setting("x", "accessToken")?.split("-")[0]; // the account's id leads its access token
    return clean((d.data ?? []).map((t: any) => ({ id: String(t.id), author: names.get(String(t.author_id)) ?? "", text: String(t.text ?? ""), at: String(t.created_at ?? ""), own: Boolean(me && String(t.author_id) === me) })));
  }
  if (channel === "facebook") {
    const page = setting("meta", "pageId");
    const d = await graphGet(`/${encodeURIComponent(id)}/comments?fields=id,message,from,created_time&order=reverse_chronological&limit=50`);
    return clean((d.data ?? []).map((c: any) => ({ id: String(c.id), author: String(c.from?.name ?? ""), text: String(c.message ?? ""), at: String(c.created_time ?? ""), own: Boolean(page && c.from?.id === page) })));
  }
  const d = await graphGet(`/${encodeURIComponent(id)}/comments?fields=id,text,username,timestamp,from&limit=50`);
  const ig = setting("meta", "instagramId");
  return clean((d.data ?? []).map((c: any) => ({ id: String(c.id), author: c.username ? `@${c.username}` : "", text: String(c.text ?? ""), at: String(c.timestamp ?? ""), own: Boolean(ig && c.from?.id === ig) })));
}

/** Answers one comment, as the connected account. Returns the platform's id for the answer. */
export async function sendReply(channel: Channel, commentId: string, text: string): Promise<{ id: string }> {
  if (!CAN_REPLY[channel]) throw new Error("TikTok does not let apps answer comments. Answer this one in the TikTok app.");
  if (!channelReady(channel)) throw new Error(`${CHANNEL_NAMES[channel]} is not connected.`);
  const body = text.trim();
  if (!body) throw new Error("Write the reply first.");
  if (channel === "youtube") return { id: String((await youtube("POST", "/youtube/v3/comments?part=snippet", { snippet: { parentId: commentId, textOriginal: body.slice(0, 5000) } })).id ?? "") };
  if (channel === "x") {
    if (xLength(body) > LIMITS.x) throw new Error(`Replies on X can be up to ${LIMITS.x} characters.`);
    return { id: String((await xCall("POST", "/2/tweets", { text: body, reply: { in_reply_to_tweet_id: commentId } })).data?.id ?? "") };
  }
  if (channel === "facebook") return { id: String((await graph(`/${encodeURIComponent(commentId)}/comments`, { message: body })).id ?? "") };
  return { id: String((await graph(`/${encodeURIComponent(commentId)}/replies`, { message: body.slice(0, 2200) })).id ?? "") };
}
