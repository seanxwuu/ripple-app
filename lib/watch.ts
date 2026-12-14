import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "./store";
import { ffmpeg } from "./edit";
import { mediaPath } from "./media";
import { canSpeak, heard, runAgent, type ChatImage } from "./llm";

// Crest watching a video from the library. The model takes pictures, not video,
// so the video is turned into still frames at even steps, each with its time,
// and (where a speech model is connected) the words spoken in it. The model
// then says what happens, with times, and that description goes back to Crest.

const MAX_FRAMES = 24;
const MAX_SPAN = 20 * 60; // seconds looked at in one go; a longer video is watched in parts

const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

export async function watchVideo(input: { videoId?: unknown; question?: unknown; from?: unknown; to?: unknown }, signal?: AbortSignal) {
  const found = mediaPath(String(input.videoId ?? ""));
  if (!found || found.item.kind !== "video") throw new Error("Pick a video from the library (list_media gives the ids).");
  const length = found.item.seconds;
  if (!length) throw new Error("The length of this video could not be read, so it can't be watched. Upload it again as an MP4.");
  const from = Math.min(Math.max(0, Number(input.from) || 0), Math.max(0, length - 0.5));
  const asked = Number(input.to) > from ? Math.min(Number(input.to), length) : length;
  const to = Math.min(asked, from + MAX_SPAN);
  const span = to - from;
  // About one frame every two seconds for a short clip, spread thinner over a long one.
  const count = Math.max(4, Math.min(MAX_FRAMES, Math.ceil(span / 2)));
  const times = Array.from({ length: count }, (_, i) => from + (span * (i + 0.5)) / count);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ripple-${store.id("watch")}-`));
  try {
    const shots: (ChatImage & { at: number })[] = [];
    for (let i = 0; i < times.length; i += 4) {
      await Promise.all(times.slice(i, i + 4).map(async (at, n) => {
        const out = path.join(dir, `f${i + n}.jpg`);
        await ffmpeg(["-ss", at.toFixed(2), "-i", found.file, "-frames:v", "1", "-vf", "scale='min(512,iw)':-2", "-q:v", "6", out]).catch(() => {});
        if (fs.existsSync(out)) shots.push({ type: "image/jpeg", data: fs.readFileSync(out).toString("base64"), at });
      }));
    }
    shots.sort((a, b) => a.at - b.at);
    if (!shots.length) throw new Error("No pictures could be taken from this video. The file may be damaged.");

    // The words spoken, where a speech model is connected and the video has sound.
    let spoken = "";
    if (canSpeak()) {
      const sound = path.join(dir, "sound.mp3");
      await ffmpeg(["-ss", from.toFixed(2), "-t", Math.min(span, 15 * 60).toFixed(2), "-i", found.file, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", sound]).catch(() => {});
      if (fs.existsSync(sound) && fs.statSync(sound).size > 2000) spoken = (await heard(fs.readFileSync(sound).toString("base64"), "audio/mp3").catch(() => null)) ?? "";
    }

    const question = String(input.question ?? "").trim().slice(0, 600);
    const seen = await runAgent({
      system: "You describe videos for a social media editor from still frames. Say only what the frames and the spoken words show. Give times as m:ss. Plain text, no preamble.",
      tools: [],
      runTool: async () => "",
      signal,
      history: [{
        role: "user",
        images: shots.map(({ type, data }) => ({ type, data })),
        content: `These are ${shots.length} frames from "${found.item.name}", ${clock(from)} to ${clock(to)} of a video ${clock(length)} long, in order, taken at: ${shots.map((s) => clock(s.at)).join(", ")}.${spoken ? `\n\nWhat is said in it:\n${spoken.slice(0, 8000)}` : "\n\nThe sound was not transcribed."}\n\n${question ? `Answer this about the video: ${question}\n\nThen ` : ""}Describe what happens, moment by moment with times: what is on screen, any text on screen, the setting, the pace and style of the edit. Then list the strongest moments for a short clip, each with a start time and a length in seconds, and say why. Between frames you are guessing; say so where it matters.`,
      }],
    });
    return {
      video: found.item.name,
      watched: `${clock(from)} to ${clock(to)} of ${clock(length)}`,
      frames: shots.length,
      ...(spoken ? { spoken: spoken.slice(0, 6000) } : { sound: canSpeak() ? "No speech was found in it." : "Not listened to: connect Gemini under Connections for Crest to hear what is said." }),
      seen,
      ...(asked > to ? { more: `Only the first ${Math.round(MAX_SPAN / 60)} minutes from ${clock(from)} were watched. Call again with from: ${Math.round(to)} for the rest.` } : {}),
      note: `You saw ${shots.length} still frames, about one every ${Math.max(1, Math.round(span / shots.length))} seconds, not every moment. For a closer look at one part, call again with from and to around it.`,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
