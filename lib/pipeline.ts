import { z } from "zod";
import * as store from "./store";
import { startJob } from "./jobs";
import { canMake, generate, type Aspect } from "./mediagen";
import { edit } from "./edit";
import { getMedia } from "./media";
import { createPost, draftPost, type Who } from "./posts";
import { CHANNELS, CHANNEL_NAMES, canPost, type Channel } from "./social";
import { nextSlot } from "./insights";
import { brandBrief } from "./brand";
import { hasLLM, structured } from "./llm";

// The whole run in one go: an idea becomes a video, gets a music track under
// it, gets a caption and hashtags for each platform, and lands as a post. By
// default the post is a draft with a suggested time, waiting for someone to
// approve it. It only goes out, or onto the schedule, on its own when the
// person asked for exactly that.

export type PipelineInput = {
  /** What the video is about, in plain words. */
  idea?: string;
  /** An existing video from the library, instead of making one. */
  mediaId?: string;
  tool?: string; seconds?: number; aspect?: string;
  /** Add a generated music track: true, or a description of the music. */
  music?: boolean | string;
  musicTool?: string;
  channels?: unknown;
  /** "draft" (the default), "best" for the best upcoming time, "now", or a date and time. */
  when?: string;
};

const Prompts = z.object({ video: z.string(), music: z.string() });

function plan(input: PipelineInput) {
  const idea = String(input.idea ?? "").trim();
  const existing = input.mediaId ? getMedia(String(input.mediaId)) : null;
  if (input.mediaId && existing?.kind !== "video") throw new Error("Pick a video from the library, or leave it out to have one made.");
  if (!existing && idea.length < 3) throw new Error("Say what the video should be about.");
  if (!existing && !canMake("video")) throw new Error("No video tool is connected. Add Higgsfield, Runway, Veo or another under Video and images in Connections.");
  const asked = CHANNELS.filter((c) => Array.isArray(input.channels) && input.channels.includes(c));
  const channels = asked.length ? asked : CHANNELS.filter((c) => canPost(c));
  const when = input.when === "now" || input.when === "best" ? input.when : input.when && input.when !== "draft" ? new Date(input.when) : "draft";
  if (when instanceof Date && (Number.isNaN(when.getTime()) || when.getTime() < Date.now() + 60_000)) throw new Error("The time to post at needs to be in the future.");
  if (when !== "draft" && !channels.length) throw new Error("No platform is connected to post to. Connect one in Connections, or make this a draft.");
  if (when !== "draft") for (const c of channels) if (!canPost(c)) throw new Error(`${CHANNEL_NAMES[c]} is not connected.`);
  const wantsMusic = Boolean(input.music);
  if (wantsMusic && !canMake("music")) throw new Error("No music tool is connected. Add ElevenLabs or Stable Audio under Music and voice in Connections, or leave the music off.");
  const aspect: Aspect = input.aspect === "16:9" || input.aspect === "1:1" ? input.aspect : "9:16";
  return { idea, existing, channels: channels.length ? channels : [...CHANNELS], when, wantsMusic, aspect };
}

export function startPipeline(input: PipelineInput, who: Who) {
  const p = plan(input);
  return startJob("pipeline", async (job) => {
    job.total = 2 + (p.existing ? 0 : 1) + (p.wantsMusic ? 2 : 0);
    const step = (stage: string) => { job.stage = stage; };
    const done = (line: string) => { job.done++; job.log.push(line); };

    // 1. Turn the idea into what the video tool and the music tool should be asked for.
    let videoPrompt = p.idea, musicPrompt = typeof input.music === "string" && input.music.trim() ? input.music.trim() : "";
    if (!p.existing && hasLLM()) {
      step("Writing the shot");
      try {
        const out = await structured({
          schema: Prompts, effort: "low",
          system: `You turn an idea for a short vertical social video into a prompt for an AI video model, and one for an AI music model.\n\n${brandBrief()}\n\n- video: one paragraph, under 90 words. Say what is seen: subject, action, setting, camera movement, lighting, mood. One continuous shot that reads in the first second with the sound off. No on-screen text, logos or real people's names.\n- music: one sentence naming genre, tempo and mood for an instrumental bed under the video. No artist names.`,
          user: p.idea,
        });
        videoPrompt = out.video.trim() || p.idea;
        musicPrompt ||= out.music.trim();
      } catch (error) {
        job.log.push(`The model could not write the shot, so the idea was used as it is. (${error instanceof Error ? error.message : error})`);
      }
    }

    // 2. The video.
    let video = p.existing;
    if (!video) {
      video = await generate({ kind: "video", tool: input.tool, prompt: videoPrompt, seconds: input.seconds, aspect: p.aspect, name: p.idea.slice(0, 60) }, job, who?.email);
      job.done++;
    }

    // 3. Music under it. If this part fails the run carries on with the video as it is.
    if (p.wantsMusic) {
      try {
        const track = await generate({ kind: "music", tool: input.musicTool, prompt: musicPrompt || `Upbeat instrumental background music for a short social video about ${p.idea || video.name}`, seconds: Math.max(10, Math.ceil(video.seconds ?? input.seconds ?? 15)), name: `Music for ${video.name}`.slice(0, 60) }, job, who?.email);
        job.done++;
        video = await edit({ action: "add-audio", videoId: video.id, audioId: track.id, volume: 80, name: video.name }, job, who?.email);
        done("Put the music under the video.");
      } catch (error) {
        job.done = Math.min(job.total - 2, job.done + 2);
        job.log.push(`The music could not be added, so the video goes on without it: ${error instanceof Error ? error.message : error}`);
      }
    }

    // 4. Captions and hashtags for each platform.
    step("Writing the captions");
    let captions = { title: p.idea.slice(0, 70), text: p.idea, texts: {} as Partial<Record<Channel, string>> };
    if (hasLLM()) {
      try {
        captions = await draftPost({ brief: p.idea || video.prompt || video.name, channels: p.channels, mediaId: video.id });
      } catch (error) {
        job.log.push(`The captions could not be written, so the idea was used as the caption: ${error instanceof Error ? error.message : error}`);
      }
    } else job.log.push("No model is connected, so the idea was used as the caption.");
    done("Wrote the captions.");

    // 5. The post: a draft with a suggested time unless something else was asked for.
    step("Making the post");
    const slot = p.when === "draft" || p.when === "best" ? nextSlot(p.channels) : null;
    const post = createPost({ ...captions, mediaId: video.id, channels: p.channels, mode: p.when === "draft" ? "draft" : p.when === "now" ? "now" : "schedule", scheduledAt: p.when instanceof Date ? p.when.toISOString() : slot?.at, slotReason: slot?.reason }, who, "pipeline");
    done(post.status === "draft" ? "Saved as a draft on the Posts page, with a suggested time." : post.status === "scheduled" ? `Scheduled for ${post.scheduledAt}.` : "Sending now.");
    return { postId: post.id, mediaId: video.id, status: post.status, scheduledAt: post.scheduledAt, slotReason: slot?.reason };
  }, store.id("run"));
}
