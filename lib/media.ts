import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import * as store from "./store";
import { currentWorkspace, PUBLIC_DEMO } from "./session";
import { derivedKey } from "./secrets";

// The library: videos, pictures and sound a workspace uploaded, generated or
// edited, kept as files next to the database. Posts attach them, and the
// Studio uses them as references and soundtracks for new ones.
const DIR = path.resolve(/*turbopackIgnore: true*/ process.env.HUB_DATA_DIR || ".data", "media");
export type MediaKind = "image" | "video" | "audio";
const TYPES: Record<string, { kind: MediaKind; ext: string }> = {
  "image/png": { kind: "image", ext: "png" },
  "image/jpeg": { kind: "image", ext: "jpg" },
  "image/webp": { kind: "image", ext: "webp" },
  "image/gif": { kind: "image", ext: "gif" },
  "video/mp4": { kind: "video", ext: "mp4" },
  "video/quicktime": { kind: "video", ext: "mov" },
  "video/webm": { kind: "video", ext: "webm" },
  "audio/mpeg": { kind: "audio", ext: "mp3" },
  "audio/wav": { kind: "audio", ext: "wav" },
  "audio/mp4": { kind: "audio", ext: "m4a" },
  "audio/ogg": { kind: "audio", ext: "ogg" },
};
export const MEDIA_LIMITS = { image: 10 * 1024 * 1024, video: Number(process.env.HUB_MAX_VIDEO_MB || 120) * 1024 * 1024, audio: 25 * 1024 * 1024, items: 1000 };

export type MediaItem = { id: string; name: string; kind: MediaKind; type: string; size: number; source: "upload" | "generated" | "edited"; tool?: string; prompt?: string; createdAt: string; createdBy?: string; /** Read from the file when it was saved, where the server could: length in seconds and frame size. */ seconds?: number; width?: number; height?: number };

const list = () => store.read<MediaItem[]>("media", []);
const safeWs = (workspace: string) => workspace.replace(/[^\w-]/g, "_");
const fileOf = (item: MediaItem, workspace = currentWorkspace()) => path.join(DIR, safeWs(workspace), `${item.id}.${TYPES[item.type].ext}`);

/** What a file really is, from its first bytes, so a renamed file can't pass as a picture. */
function sniff(bytes: Buffer): string | null {
  const hex = bytes.subarray(0, 12).toString("hex");
  if (hex.startsWith("89504e470d0a1a0a")) return "image/png";
  if (hex.startsWith("ffd8ff")) return "image/jpeg";
  if (hex.startsWith("47494638")) return "image/gif";
  if (hex.startsWith("52494646") && bytes.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (hex.startsWith("1a45dfa3")) return "video/webm";
  if (hex.startsWith("52494646") && bytes.subarray(8, 12).toString() === "WAVE") return "audio/wav";
  if (hex.startsWith("4f676753")) return "audio/ogg";
  if (hex.startsWith("494433") || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  if (bytes.subarray(4, 8).toString() === "ftyp") {
    const brand = bytes.subarray(8, 12).toString();
    return brand.startsWith("qt") ? "video/quicktime" : brand.startsWith("M4A") ? "audio/mp4" : "video/mp4";
  }
  return null;
}

export const listMedia = () => list();
export const getMedia = (id: string) => list().find((m) => m.id === id) ?? null;

export function saveMedia(bytes: Buffer, meta: { name?: string; source: MediaItem["source"]; tool?: string; prompt?: string; createdBy?: string }): MediaItem {
  if (PUBLIC_DEMO) throw new Error("The public demo doesn't store files. Run the hub yourself to use the media library.");
  const type = sniff(bytes);
  if (!type) throw new Error("That file isn't a video, picture or sound Ripple can use. MP4, MOV, WebM, PNG, JPEG, WebP, GIF, MP3, WAV and M4A work.");
  const { kind, ext } = TYPES[type];
  if (bytes.length > MEDIA_LIMITS[kind]) throw new Error(`That ${kind} is over the ${Math.round(MEDIA_LIMITS[kind] / 1048576)} MB limit.`);
  const all = list();
  if (all.length >= MEDIA_LIMITS.items) throw new Error(`The library holds up to ${MEDIA_LIMITS.items} files. Delete some first.`);
  const item: MediaItem = {
    id: store.id("med"),
    name: (meta.name || `${meta.source === "generated" ? "Generated" : meta.source === "edited" ? "Edited" : "Uploaded"} ${kind}`).replace(/[\r\n]/g, " ").slice(0, 120),
    kind, type, size: bytes.length, source: meta.source,
    ...(meta.tool ? { tool: meta.tool } : {}),
    ...(meta.prompt ? { prompt: meta.prompt.slice(0, 2000) } : {}),
    createdAt: new Date().toISOString(),
    ...(meta.createdBy ? { createdBy: meta.createdBy } : {}),
  };
  const file = fileOf(item);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  void ext;
  if (kind !== "image") Object.assign(item, measure(file));
  store.write("media", [item, ...all]);
  return item;
}

/** Length and frame size, read with ffprobe where it is installed. Nothing when it isn't, or the file can't be read. */
function measure(file: string): Pick<MediaItem, "seconds" | "width" | "height"> {
  try {
    const out = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file], { timeout: 8000, encoding: "utf8" });
    if (out.status !== 0) return {};
    const info = JSON.parse(out.stdout);
    const video = (info.streams ?? []).find((x: any) => x.codec_type === "video" && x.width);
    const seconds = Number(info.format?.duration);
    return { ...(Number.isFinite(seconds) && seconds > 0 ? { seconds: Math.round(seconds * 10) / 10 } : {}), ...(video ? { width: Number(video.width), height: Number(video.height) } : {}) };
  } catch {
    return {};
  }
}

/** Where a library file is on disk, for tools that work on files (ffmpeg). */
export function mediaPath(id: string): { item: MediaItem; file: string } | null {
  const item = getMedia(id);
  return item && fs.existsSync(fileOf(item)) ? { item, file: fileOf(item) } : null;
}

export function renameMedia(id: string, name: unknown) {
  const all = list();
  const item = all.find((m) => m.id === id);
  if (!item) throw new Error("That file is no longer in the library.");
  item.name = String(name ?? "").replace(/[\r\n]/g, " ").trim().slice(0, 120) || item.name;
  store.write("media", all);
  return item;
}

export function readMedia(id: string, workspace = currentWorkspace()): { item: MediaItem; bytes: Buffer } | null {
  const item = store.read<MediaItem[]>("media", [], workspace).find((m) => m.id === id);
  if (!item) return null;
  try {
    return { item, bytes: fs.readFileSync(fileOf(item, workspace)) };
  } catch {
    return null;
  }
}

export function deleteMedia(id: string) {
  const item = getMedia(id);
  if (!item) return;
  fs.rmSync(fileOf(item), { force: true });
  store.write("media", list().filter((m) => m.id !== id));
}

/** Removes every file a workspace stored (used when a demo is reset or deleted). */
export function purgeMedia(workspace: string) {
  fs.rmSync(path.join(DIR, safeWs(workspace)), { recursive: true, force: true });
}

// A link that works without signing in, for networks that fetch a file by
// address (Instagram and Facebook do). It names one file and expires.
const sign = (text: string) => crypto.createHmac("sha256", derivedKey("session")).update(`media|${text}`).digest("base64url").slice(0, 32);
export function publicMediaPath(id: string, minutes = 60) {
  const exp = Date.now() + minutes * 60_000;
  const body = `${currentWorkspace()}.${id}.${exp}`;
  return `/api/public-media/${Buffer.from(body).toString("base64url")}.${sign(body)}`;
}
export function readPublicMedia(token: string) {
  const [encoded, sig] = token.split(".");
  if (!encoded || !sig) return null;
  const body = Buffer.from(encoded, "base64url").toString();
  const expected = sign(body);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const [workspace, id, exp] = body.split(".");
  if (!workspace || !id || Number(exp) < Date.now()) return null;
  return readMedia(id, workspace);
}
