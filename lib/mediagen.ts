import { connected, displayName, setting } from "./connections";
import { meter, noteConnection } from "./usage";
import { userFetch } from "./safe-fetch";
import { readMedia, saveMedia, type MediaItem } from "./media";
import type { Job } from "./types";
import { startJob } from "./jobs";
import * as store from "./store";

// Making things for the Studio: videos, pictures, music and voice-overs. Each
// tool takes a prompt and, where it can, reference pictures from the library;
// the result is saved to the library. Built from each vendor's published API,
// and every address can be pointed at a stand-in server through an
// environment variable for testing.
export type MakeKind = "video" | "image" | "music" | "voice";
export const MAKE_KINDS: MakeKind[] = ["video", "image", "music", "voice"];
export type Aspect = "9:16" | "16:9" | "1:1";
type Ask = { kind: MakeKind; prompt: string; references: { type: string; bytes: Buffer }[]; seconds?: number; aspect: Aspect };
type Made = { bytes: Buffer; note?: string };
type Tool = { id: string; makes: MakeKind[]; references: boolean; run(ask: Ask, job: Job): Promise<Made> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const base = (env: string, fallback: string) => (process.env[env] || fallback).replace(/\/+$/, "");
const nearest = (wanted: number | undefined, choices: number[], fallback: number) => choices.reduce((best, s) => (Math.abs(s - (wanted ?? fallback)) < Math.abs(best - (wanted ?? fallback)) ? s : best), fallback);

async function json(name: string, res: Response) {
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok) throw new Error(`${name} answered ${res.status}: ${String(data?.error?.message ?? data?.message ?? data?.detail?.message ?? data?.error ?? text.slice(0, 200) ?? "request failed").slice(0, 300)}`);
  return data;
}
/** The file itself as the answer: the bytes, or the vendor's error in words. */
async function file(name: string, res: Response) {
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let data: any = null;
    try { data = JSON.parse(text); } catch {}
    throw new Error(`${name} answered ${res.status}: ${String(data?.detail?.message ?? data?.error?.message ?? data?.message ?? data?.errors?.[0] ?? data?.name ?? text.slice(0, 200) ?? "request failed").slice(0, 300)}`);
  }
  return Buffer.from(await res.arrayBuffer());
}
async function download(name: string, url: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${name} made the file but it could not be downloaded (${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}
/** Waits for a job at the vendor to finish, updating the progress line. */
async function poll<T>(job: Job, label: string, check: () => Promise<{ done?: T; failed?: string }>, everyMs = 5000, maxMs = 20 * 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const state = await check();
    if (state.failed) throw new Error(state.failed);
    if (state.done !== undefined) return state.done;
    if (Date.now() - started > maxMs) throw new Error(`${label} was still working after ${Math.round(maxMs / 60_000)} minutes. Check the tool itself; nothing was saved.`);
    job.stage = `${label} is working (${Math.round((Date.now() - started) / 1000)}s)`;
    await sleep(Number(process.env.HUB_POLL_MS) || everyMs);
  }
}

// ---------- Google: Veo for video, its image model for pictures ----------
// Both run on the same Gemini API key. Veo is a long-running job:
//   POST /v1beta/models/{model}:predictLongRunning  →  { name }   then   GET /v1beta/{name} until done.
async function veoVideo(ask: Ask, job: Job): Promise<Made> {
  const root = base("GEMINI_API_BASE", "https://generativelanguage.googleapis.com");
  const headers = { "Content-Type": "application/json", "x-goog-api-key": setting("veo")! };
  const model = setting("veo", "videoModel") || "veo-3.0-generate-001";
  const ref = ask.references[0];
  const started = await fetch(`${root}/v1beta/models/${encodeURIComponent(model)}:predictLongRunning`, {
    method: "POST",
    headers,
    body: JSON.stringify({ instances: [{ prompt: ask.prompt, ...(ref ? { image: { bytesBase64Encoded: ref.bytes.toString("base64"), mimeType: ref.type } } : {}) }], parameters: { aspectRatio: ask.aspect === "16:9" ? "16:9" : "9:16" } }),
    signal: AbortSignal.timeout(120_000),
  });
  if (started.status === 404) throw new Error(`Google has no video model called "${model}" for this key. Check the current Veo model name in Google AI Studio and enter it as the video model on the connection.`);
  const operation = (await json("Google Veo", started))?.name;
  if (!operation) throw new Error("Google Veo did not start the video. Video needs a Gemini API key with billing switched on.");
  const uri = await poll(job, "Google Veo", async () => {
    const op = await json("Google Veo", await fetch(`${root}/v1beta/${operation}`, { headers }));
    if (!op.done) return {};
    if (op.error) return { failed: `Google Veo could not make that video: ${op.error.message ?? "no reason given"}` };
    const out = op.response?.generateVideoResponse ?? op.response ?? {};
    const found = out.generatedSamples?.[0]?.video?.uri ?? out.generatedVideos?.[0]?.video?.uri;
    return found ? { done: found as string } : { failed: `Google Veo returned no video${out.raiMediaFilteredReasons?.[0] ? `: ${out.raiMediaFilteredReasons[0]}` : ". Try rewording the prompt."}` };
  }, 10_000);
  const notes = [ask.references.length > 1 ? "Veo starts from one reference picture; the first was used." : "", ask.aspect === "1:1" ? "Veo makes tall or wide videos, not square; this one is tall." : ""].filter(Boolean).join(" ");
  return { bytes: await download("Google Veo", uri, { "x-goog-api-key": headers["x-goog-api-key"] }), note: notes || undefined };
}

const veo: Tool = {
  id: "veo",
  makes: ["video", "image"],
  references: true,
  async run(ask, job) {
    if (ask.kind === "video") return veoVideo(ask, job);
    const model = setting("veo", "model") || "gemini-2.5-flash-image";
    const parts = [...ask.references.map((r) => ({ inlineData: { mimeType: r.type, data: r.bytes.toString("base64") } })), { text: `${ask.prompt}\n\nAspect ratio: ${ask.aspect}.` }];
    const data = await json("Google", await fetch(`${base("GEMINI_API_BASE", "https://generativelanguage.googleapis.com")}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": setting("veo")! },
      body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } }),
      signal: AbortSignal.timeout(180_000),
    }));
    const found = (data?.candidates ?? []).flatMap((c: any) => c?.content?.parts ?? []).find((p: any) => p?.inlineData?.data || p?.inline_data?.data);
    const b64 = found?.inlineData?.data ?? found?.inline_data?.data;
    if (!b64) throw new Error(`Google returned no picture${data?.candidates?.[0]?.finishReason ? ` (${data.candidates[0].finishReason})` : ""}. Try rewording the prompt, or check the model name on the connection.`);
    return { bytes: Buffer.from(b64, "base64") };
  },
};

// ---------- Runway ----------
// POST /v1/text_to_video or /v1/image_to_video  →  { id }   then   GET /v1/tasks/{id} until SUCCEEDED,
// whose output is a list of addresses that expire, so the file is fetched straight away.
const runway: Tool = {
  id: "runway",
  makes: ["video"],
  references: true,
  async run(ask, job) {
    const root = base("RUNWAY_API_BASE", "https://api.dev.runwayml.com");
    const headers = { Authorization: `Bearer ${setting("runway")}`, "Content-Type": "application/json", "X-Runway-Version": process.env.RUNWAY_API_VERSION || "2024-11-06" };
    const ratio = ask.aspect === "16:9" ? "1280:720" : ask.aspect === "1:1" ? "960:960" : "720:1280";
    const duration = nearest(ask.seconds, [5, 10], 5);
    const ref = ask.references[0];
    const body = ref
      ? { model: setting("runway", "imageVideoModel") || "gen4_turbo", promptImage: `data:${ref.type};base64,${ref.bytes.toString("base64")}`, promptText: ask.prompt.slice(0, 1000), ratio, duration }
      : { model: setting("runway", "videoModel") || "gen4.5", promptText: ask.prompt.slice(0, 1000), ratio, duration };
    const made = await json("Runway", await fetch(`${root}/v1/${ref ? "image_to_video" : "text_to_video"}`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) }));
    if (!made?.id) throw new Error("Runway did not start the video.");
    const url = await poll(job, "Runway", async () => {
      const t = await json("Runway", await fetch(`${root}/v1/tasks/${made.id}`, { headers }));
      if (t.status === "SUCCEEDED") return t.output?.[0] ? { done: String(t.output[0]) } : { failed: "Runway finished without a video." };
      if (t.status === "FAILED" || t.status === "CANCELLED") return { failed: `Runway could not make that video: ${t.failure ?? t.failureCode ?? "no reason given"}` };
      return {};
    });
    return { bytes: await download("Runway", url), note: ask.references.length > 1 ? "Runway starts from one picture; the first was used." : undefined };
  },
};

// ---------- OpenAI: Sora for video, and pictures ----------
const openai: Tool = {
  id: "openai-media",
  makes: ["video", "image"],
  references: true,
  async run(ask, job) {
    const root = base("OPENAI_API_BASE", "https://api.openai.com");
    const auth = { Authorization: `Bearer ${setting("openai-media")}` };
    if (ask.kind === "image") {
      const model = setting("openai-media", "imageModel") || "gpt-image-1";
      const size = ask.aspect === "16:9" ? "1536x1024" : ask.aspect === "1:1" ? "1024x1024" : "1024x1536";
      let data: any;
      if (ask.references.length) {
        const form = new FormData();
        form.set("model", model);
        form.set("prompt", ask.prompt);
        form.set("size", size);
        ask.references.slice(0, 4).forEach((r, i) => form.append("image[]", new Blob([new Uint8Array(r.bytes)], { type: r.type }), `reference-${i}.${r.type.split("/")[1]}`));
        data = await json("OpenAI", await fetch(`${root}/v1/images/edits`, { method: "POST", headers: auth, body: form, signal: AbortSignal.timeout(240_000) }));
      } else {
        data = await json("OpenAI", await fetch(`${root}/v1/images/generations`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ model, prompt: ask.prompt, size }), signal: AbortSignal.timeout(240_000) }));
      }
      const first = data?.data?.[0];
      if (first?.b64_json) return { bytes: Buffer.from(first.b64_json, "base64") };
      if (first?.url) return { bytes: await download("OpenAI", first.url) };
      throw new Error("OpenAI returned no picture.");
    }
    const form = new FormData();
    form.set("model", setting("openai-media", "videoModel") || "sora-2");
    form.set("prompt", ask.prompt);
    form.set("seconds", String(nearest(ask.seconds, [4, 8, 12], 8)));
    form.set("size", ask.aspect === "16:9" ? "1280x720" : "720x1280");
    const ref = ask.references[0];
    if (ref) form.set("input_reference", new Blob([new Uint8Array(ref.bytes)], { type: ref.type }), `reference.${ref.type.split("/")[1]}`);
    const made = await json("Sora", await fetch(`${root}/v1/videos`, { method: "POST", headers: auth, body: form, signal: AbortSignal.timeout(120_000) }));
    await poll(job, "Sora", async () => {
      const v = await json("Sora", await fetch(`${root}/v1/videos/${made.id}`, { headers: auth }));
      return v.status === "completed" ? { done: true } : v.status === "failed" ? { failed: `Sora could not make that video: ${v.error?.message ?? "no reason given"}` } : {};
    });
    return { bytes: await download("Sora", `${root}/v1/videos/${made.id}/content`, auth), note: ask.references.length > 1 ? "Sora uses one reference picture; the first was used." : undefined };
  },
};

// ---------- Synthesia: a presenter reading a script ----------
// Videos are made through Synthesia's v2 API (api.synthesia.io/v2), which only
// accepts a key with the "Legacy (v2)" scope.
const synthesiaAccess = (error: unknown) => {
  const text = error instanceof Error ? error.message : String(error);
  return / 40[13]:/.test(text) ? new Error("Synthesia refused this key for making videos. Ripple uses Synthesia's v2 API, which needs the \"Legacy (v2)\" scope switched to Access on the key. Synthesia only offers that scope on a plan with API access, so if it is greyed out, the plan has to be upgraded first.") : (error as Error);
};
const synthesia: Tool = {
  id: "synthesia",
  makes: ["video"],
  references: false,
  async run(ask, job) {
    const root = base("SYNTHESIA_API_BASE", "https://api.synthesia.io");
    const headers = { Authorization: setting("synthesia")!, "Content-Type": "application/json" };
    const made = await json("Synthesia", await fetch(`${root}/v2/videos`, {
      method: "POST",
      headers,
      body: JSON.stringify({ test: setting("synthesia", "test") === "yes", title: ask.prompt.slice(0, 60), aspectRatio: ask.aspect, input: [{ scriptText: ask.prompt.slice(0, 3000), avatar: setting("synthesia", "avatar") || "anna_costume1_cameraA", background: setting("synthesia", "background") || "off_white" }] }),
    })).catch((error) => { throw synthesiaAccess(error); });
    const url = await poll(job, "Synthesia", async () => {
      const v = await json("Synthesia", await fetch(`${root}/v2/videos/${made.id}`, { headers }));
      return v.status === "complete" && v.download ? { done: v.download as string } : ["error", "rejected", "failed"].includes(v.status) ? { failed: "Synthesia could not make that video. Check the script and the avatar on the connection." } : {};
    }, 15_000, 30 * 60_000);
    return { bytes: await download("Synthesia", url), note: "The prompt was used as the presenter's script." };
  },
};

// ---------- Higgsfield ----------
// POST /{model path} { prompt, aspect_ratio }  →  { request_id }   then   GET /requests/{id}/status until completed.
/** Higgsfield shows one key, "id:secret". Older accounts got the two halves separately; either way works, and a whole key pasted into both boxes is not doubled. */
function higgsfieldKey() {
  const key = (setting("higgsfield") ?? "").trim(), id = (setting("higgsfield", "keyId") ?? "").trim();
  return key.includes(":") || !id ? key : id.includes(":") ? id : `${id}:${key}`;
}

const higgsfield: Tool = {
  id: "higgsfield",
  makes: ["video", "image"],
  references: false,
  async run(ask, job) {
    const root = base("HIGGSFIELD_API_BASE", "https://platform.higgsfield.ai");
    const headers = { Authorization: `Key ${higgsfieldKey()}`, "Content-Type": "application/json", Accept: "application/json" };
    const model = (setting("higgsfield", ask.kind === "video" ? "videoModel" : "imageModel") || "").replace(/^\/+|\/+$/g, "");
    if (!model) throw new Error(`Enter the Higgsfield ${ask.kind} model on the connection (its path from Higgsfield's API docs).`);
    const made = await json("Higgsfield", await fetch(`${root}/${model}`, { method: "POST", headers, body: JSON.stringify({ prompt: ask.prompt, aspect_ratio: ask.aspect, ...(ask.kind === "video" && ask.seconds ? { duration: ask.seconds } : {}) }) }));
    const id = made.request_id ?? made.id;
    if (!id) throw new Error("Higgsfield did not start the request.");
    const url = await poll(job, "Higgsfield", async () => {
      const v = await json("Higgsfield", await fetch(`${root}/requests/${id}/status`, { headers }));
      const found = v.video?.url ?? v.images?.[0]?.url ?? v.image?.url;
      return v.status === "completed" && found ? { done: found as string } : ["failed", "nsfw", "canceled"].includes(v.status) ? { failed: `Higgsfield ended that request as "${v.status}".` } : {};
    });
    return { bytes: await download("Higgsfield", url) };
  },
};

// ---------- ElevenLabs: music, and voice-overs ----------
//   POST /v1/music { prompt, music_length_ms }                  →  the track itself
//   POST /v1/text-to-speech/{voice id} { text, model_id }       →  the reading itself
const elevenlabs: Tool = {
  id: "elevenlabs",
  makes: ["music", "voice"],
  references: false,
  async run(ask) {
    const root = base("ELEVENLABS_API_BASE", "https://api.elevenlabs.io");
    const headers = { "xi-api-key": setting("elevenlabs")!, "Content-Type": "application/json", Accept: "audio/mpeg" };
    if (ask.kind === "voice") {
      const voice = setting("elevenlabs", "voiceId");
      if (!voice) throw new Error("Enter a voice ID on the ElevenLabs connection to make voice-overs (copy it from a voice in your ElevenLabs voice library).");
      return { bytes: await file("ElevenLabs", await fetch(`${root}/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, { method: "POST", headers, body: JSON.stringify({ text: ask.prompt.slice(0, 5000), model_id: process.env.ELEVENLABS_VOICE_MODEL || "eleven_multilingual_v2" }), signal: AbortSignal.timeout(180_000) })), note: "The prompt was read out as the script." };
    }
    const seconds = Math.min(Math.max(ask.seconds ?? 30, 10), 300);
    return { bytes: await file("ElevenLabs", await fetch(`${root}/v1/music?output_format=mp3_44100_128`, { method: "POST", headers, body: JSON.stringify({ prompt: ask.prompt.slice(0, 2000), music_length_ms: seconds * 1000 }), signal: AbortSignal.timeout(600_000) })) };
  },
};

// ---------- Stability AI: Stable Audio ----------
//   POST /v2beta/audio/stable-audio-2/text-to-audio (form: prompt, duration, output_format)  →  the track itself
const stability: Tool = {
  id: "stability",
  makes: ["music"],
  references: false,
  async run(ask) {
    const form = new FormData();
    form.set("prompt", ask.prompt.slice(0, 2000));
    form.set("duration", String(Math.min(Math.max(ask.seconds ?? 30, 5), 190)));
    form.set("output_format", "mp3");
    return { bytes: await file("Stable Audio", await fetch(`${base("STABILITY_API_BASE", "https://api.stability.ai")}/v2beta/audio/stable-audio-2/text-to-audio`, { method: "POST", headers: { Authorization: `Bearer ${setting("stability")}`, Accept: "audio/*" }, body: form, signal: AbortSignal.timeout(600_000) })) };
  },
};

// ---------- Any other tool, through your own endpoint ----------
// POST { kind, prompt, aspect, seconds, references: [{ type, data (base64) }] } and answer
// { "url": "https://…" } or { "data": "<base64>" }.
const custom = (id: "media-other" | "music-other", makes: MakeKind[]): Tool => ({
  id,
  makes,
  references: id === "media-other",
  async run(ask) {
    const token = setting(id, "token");
    const res = await userFetch(setting(id, "url")!, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ kind: ask.kind, prompt: ask.prompt, aspect: ask.aspect, seconds: ask.seconds, references: ask.references.map((r) => ({ type: r.type, data: r.bytes.toString("base64") })) }), signal: AbortSignal.timeout(900_000) });
    const data = await json(displayName(id), res);
    const first = Array.isArray(data) ? data[0] : data;
    if (typeof first?.data === "string") return { bytes: Buffer.from(first.data, "base64") };
    if (typeof first?.url === "string") {
      const got = await userFetch(first.url);
      if (!got.ok) throw new Error(`The file at the returned address could not be downloaded (${got.status}).`);
      return { bytes: Buffer.from(await got.arrayBuffer()) };
    }
    throw new Error('The endpoint answered without a file. It should return { "url": "…" } or { "data": "<base64>" }.');
  },
});

// Listed in the order they are offered, so the first connected tool that makes a kind is the default for it.
const TOOLS: Tool[] = [higgsfield, runway, veo, openai, synthesia, custom("media-other", ["video", "image"]), elevenlabs, stability, custom("music-other", ["music", "voice"])];
const KIND_WORDS: Record<MakeKind, string> = { video: "video", image: "picture", music: "music track", voice: "voice-over" };

/** What a tool is called for the kind being made: OpenAI's key makes pictures, and videos with Sora. */
const toolName = (id: string, kind: MakeKind) => (id === "openai-media" && kind === "video" ? "Sora" : id === "veo" && kind === "image" ? "Google (image model)" : displayName(id).replace(/ \(.*\)$/, ""));

export const mediaTools = () => TOOLS.filter((t) => connected(t.id)).map((t) => ({ id: t.id, name: displayName(t.id), makes: t.makes, references: t.references, names: Object.fromEntries(t.makes.map((k) => [k, toolName(t.id, k)])) }));
/** Whether anything connected can make this kind of thing. */
export const canMake = (kind: MakeKind) => TOOLS.some((t) => connected(t.id) && t.makes.includes(kind));

export type GenerateInput = { tool?: string; kind?: string; prompt?: string; references?: string[]; seconds?: number; aspect?: string; name?: string };

/** Checks a request and picks the tool, before anything is started. */
function plan(input: GenerateInput) {
  const kind = (MAKE_KINDS as string[]).includes(String(input.kind)) ? (input.kind as MakeKind) : "video";
  const prompt = String(input.prompt ?? "").trim();
  if (prompt.length < 3) throw new Error(kind === "voice" ? "Write the script to read out." : "Describe what to make.");
  if (prompt.length > 5000) throw new Error("Keep the description under 5,000 characters.");
  const tool = TOOLS.find((t) => t.id === input.tool && connected(t.id)) ?? TOOLS.find((t) => connected(t.id) && t.makes.includes(kind));
  if (!tool) throw new Error(`No tool that makes a ${KIND_WORDS[kind]} is connected. Add one under ${kind === "music" || kind === "voice" ? "Music and voice" : "Video and images"} in Connections.`);
  if (!tool.makes.includes(kind)) throw new Error(`${displayName(tool.id)} does not make a ${KIND_WORDS[kind]}. Pick another tool.`);
  const aspect: Aspect = input.aspect === "16:9" || input.aspect === "1:1" ? input.aspect : "9:16";
  const references = (Array.isArray(input.references) ? input.references : []).slice(0, 4).flatMap((id) => {
    const found = readMedia(String(id));
    return found && found.item.kind === "image" ? [{ type: found.item.type, bytes: found.bytes }] : [];
  });
  return { kind, prompt, tool, aspect, references, seconds: Number(input.seconds) || undefined };
}

/** Makes one thing and saves it to the library. Runs inside a job, which shows its progress. */
export async function generate(input: GenerateInput, job: Job, createdBy?: string): Promise<MediaItem> {
  const { kind, prompt, tool, aspect, references, seconds } = plan(input);
  const name = toolName(tool.id, kind);
  job.stage = `Asking ${name} for a ${KIND_WORDS[kind]}`;
  let made: Made;
  try {
    made = await tool.run({ kind, prompt, references: tool.references ? references : [], seconds, aspect }, job);
    noteConnection(tool.id, true);
  } catch (error) {
    noteConnection(tool.id, false, error instanceof Error ? error.message : String(error));
    throw error;
  }
  const item = saveMedia(made.bytes, { name: input.name || prompt.slice(0, 60), source: "generated", tool: name, prompt, createdBy });
  meter("media", name);
  if (!tool.references && references.length) job.log.push(`${name} can't use reference pictures, so they were left out.`);
  if (made.note) job.log.push(made.note);
  job.log.push(`Saved "${item.name}" to the library.`);
  return item;
}

/** Starts a generation job. The finished file lands in the library; the job's result names it. */
export function startGeneration(input: GenerateInput, createdBy?: string) {
  plan(input); // refuse a bad request now, not a minute into a job
  return startJob("media", async (job) => {
    job.total = 1;
    const item = await generate(input, job, createdBy);
    job.done = 1;
    return { mediaId: item.id, kind: item.kind };
  }, store.id("run")); // its own lane, so several things can be made at once
}

// ---------- Checking a key ----------
export async function testMediaTool(id: string) {
  if (id === "veo") {
    const model = setting("veo", "videoModel") || "veo-3.0-generate-001";
    const res = await fetch(`${base("GEMINI_API_BASE", "https://generativelanguage.googleapis.com")}/v1beta/models/${encodeURIComponent(model)}`, { headers: { "x-goog-api-key": setting("veo")! } });
    if (res.status === 404) throw new Error(`The key works, but Google has no model called "${model}". Check the current Veo model name in Google AI Studio and enter it on the connection.`);
    await json("Google", res);
    return `Key works and the video model "${model}" is available. Google only makes videos on keys with billing switched on.`;
  }
  if (id === "openai-media") {
    await json("OpenAI", await fetch(`${base("OPENAI_API_BASE", "https://api.openai.com")}/v1/models`, { headers: { Authorization: `Bearer ${setting("openai-media")}` } }));
    return "Key works. Sora video and pictures depend on what your OpenAI account has access to.";
  }
  if (id === "runway") {
    const org = await json("Runway", await fetch(`${base("RUNWAY_API_BASE", "https://api.dev.runwayml.com")}/v1/organization`, { headers: { Authorization: `Bearer ${setting("runway")}`, "X-Runway-Version": process.env.RUNWAY_API_VERSION || "2024-11-06" } }));
    return `Key works.${typeof org?.creditBalance === "number" ? ` ${org.creditBalance.toLocaleString("en-US")} credits left.` : ""}`;
  }
  if (id === "synthesia") {
    await json("Synthesia", await fetch(`${base("SYNTHESIA_API_BASE", "https://api.synthesia.io")}/v2/videos?limit=1`, { headers: { Authorization: setting("synthesia")! } })).catch((error) => { throw synthesiaAccess(error); });
    return "Key works for making videos.";
  }
  if (id === "elevenlabs") {
    const me = await json("ElevenLabs", await fetch(`${base("ELEVENLABS_API_BASE", "https://api.elevenlabs.io")}/v1/user`, { headers: { "xi-api-key": setting("elevenlabs")! } }));
    return `Key works${me?.subscription?.tier ? ` (${me.subscription.tier} plan)` : ""}.${setting("elevenlabs", "voiceId") ? "" : " Add a voice ID to make voice-overs; music works without one."}`;
  }
  if (id === "stability") {
    const me = await json("Stability AI", await fetch(`${base("STABILITY_API_BASE", "https://api.stability.ai")}/v1/user/balance`, { headers: { Authorization: `Bearer ${setting("stability")}` } }));
    return `Key works.${typeof me?.credits === "number" ? ` ${Math.round(me.credits).toLocaleString("en-US")} credits left.` : ""}`;
  }
  return "Saved. It is checked the first time you make something with it.";
}
