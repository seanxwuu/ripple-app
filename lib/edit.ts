import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "./store";
import { mediaPath, saveMedia, type MediaItem } from "./media";
import { startJob } from "./jobs";
import type { Job } from "./types";

// Editing in the Studio, done on this server with ffmpeg: put a music track or
// voice-over under a video, cut a clip out of a longer one, and reframe to the
// tall 9:16 shape that Reels, Shorts and TikTok want. The original is never
// changed; each edit is saved to the library as a new file.

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";

export function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 15 * 60_000);
    child.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new Error(error.code === "ENOENT" ? "Video editing needs ffmpeg on the server, and it is not installed. It ships in Ripple's Docker image; on another setup, install ffmpeg." : error.message));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`The edit could not be made: ${err.trim().split("\n").pop() || "ffmpeg stopped"}`));
    });
  });
}

function need(id: unknown, kind: "video" | "audio") {
  const found = mediaPath(String(id ?? ""));
  if (!found || found.item.kind !== kind) throw new Error(kind === "video" ? "Pick a video from the library." : "Pick a music track or voice-over from the library.");
  return found;
}

async function withOut<T>(run: (out: string) => Promise<T>) {
  const out = path.join(os.tmpdir(), `ripple-${store.id("edit")}.mp4`);
  try {
    return await run(out);
  } finally {
    fs.rmSync(out, { force: true });
  }
}

export type EditInput = { action?: string; videoId?: string; audioId?: string; /** 0 to 100: how loud the added track is. */ volume?: number; /** Keep the video's own sound under the new track. */ keepSound?: boolean; start?: number; seconds?: number; name?: string };
const ACTIONS = ["add-audio", "clip", "vertical"] as const;

function plan(input: EditInput) {
  const action = ACTIONS.find((a) => a === input.action);
  if (!action) throw new Error("Choose an edit: add-audio, clip or vertical.");
  const video = need(input.videoId, "video");
  const audio = action === "add-audio" ? need(input.audioId, "audio") : null;
  const start = Math.max(0, Number(input.start) || 0);
  const seconds = Number(input.seconds) > 0 ? Number(input.seconds) : undefined;
  if (action === "clip" && !seconds) throw new Error("Say how many seconds the clip should be.");
  if (action === "clip" && video.item.seconds && start >= video.item.seconds) throw new Error(`That video is ${Math.round(video.item.seconds)} seconds long, so a clip can't start at ${start}.`);
  return { action, video, audio, start, seconds, volume: Math.min(Math.max(Number(input.volume ?? 100), 0), 200) / 100, keepSound: Boolean(input.keepSound) };
}

export async function edit(input: EditInput, job: Job, createdBy?: string): Promise<MediaItem> {
  const p = plan(input);
  const base = p.video.item.name.replace(/\.\w+$/, "");
  return withOut(async (out) => {
    if (p.action === "add-audio") {
      job.stage = "Putting the sound under the video";
      // The track is cut to the video's length. With the video's own sound kept, the two are mixed.
      const hasSound = p.keepSound;
      const filter = hasSound ? `[1:a]volume=${p.volume}[m];[0:a][m]amix=inputs=2:duration=first:dropout_transition=0[a]` : `[1:a]volume=${p.volume}[a]`;
      const args = ["-i", p.video.file, "-stream_loop", "-1", "-i", p.audio!.file, "-filter_complex", filter, "-map", "0:v:0", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", out];
      await ffmpeg(args).catch(async (error) => {
        // A silent video has no sound of its own to keep: lay the track on alone.
        if (!hasSound) throw error;
        await ffmpeg(["-i", p.video.file, "-stream_loop", "-1", "-i", p.audio!.file, "-filter_complex", `[1:a]volume=${p.volume}[a]`, "-map", "0:v:0", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", out]);
      });
      return saveMedia(fs.readFileSync(out), { name: input.name || `${base} + ${p.audio!.item.name.replace(/\.\w+$/, "")}`.slice(0, 80), source: "edited", tool: "Ripple", prompt: p.video.item.prompt, createdBy });
    }
    if (p.action === "clip") {
      job.stage = "Cutting the clip";
      await ffmpeg(["-ss", String(p.start), "-i", p.video.file, "-t", String(p.seconds), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-movflags", "+faststart", out]);
      return saveMedia(fs.readFileSync(out), { name: input.name || `${base} (clip ${p.start}s–${p.start + p.seconds!}s)`.slice(0, 80), source: "edited", tool: "Ripple", prompt: p.video.item.prompt, createdBy });
    }
    job.stage = "Reframing to 9:16";
    // The middle of the frame is kept, at full height.
    await ffmpeg(["-i", p.video.file, "-vf", "crop='min(iw,ih*9/16)':'min(ih,iw*16/9)',scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "copy", "-movflags", "+faststart", out]);
    return saveMedia(fs.readFileSync(out), { name: input.name || `${base} (9:16)`.slice(0, 80), source: "edited", tool: "Ripple", prompt: p.video.item.prompt, createdBy });
  });
}

/** Starts an edit as a background job. The job's result names the new file. */
export function startEdit(input: EditInput, createdBy?: string) {
  plan(input);
  return startJob("edit", async (job) => {
    job.total = 1;
    const item = await edit(input, job, createdBy);
    job.done = 1;
    job.log.push(`Saved "${item.name}" to the library.`);
    return { mediaId: item.id, kind: item.kind };
  }, store.id("run"));
}
