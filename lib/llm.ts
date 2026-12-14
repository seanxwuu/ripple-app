import Anthropic from "@anthropic-ai/sdk";
import { meter, noteConnection } from "./usage";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { connected, connector, CONNECTORS, displayName, setting } from "./connections";
import * as store from "./store";
import { userFetch } from "./safe-fetch";

// The "brain": whichever LLM runs the assistant, ICP scoring and copywriting.
// Claude goes through the Anthropic SDK. OpenAI and Gemini go through their
// REST APIs with the customer's own key, so each customer spends their own
// credits on the model they already use.
type Brain = { id: string; name: string; model: string; kind: "anthropic" | "gemini" | "compat" };

// Every connector that can act as the brain, in catalog order.
const brainConnectors = () => CONNECTORS.filter((c) => c.brain);

export function activeBrain(): Brain | null {
  const ready = brainConnectors().filter((c) => connected(c.id));
  const chosen = store.read<string | null>("brain", null);
  const c = ready.find((x) => x.id === chosen) ?? ready[0];
  if (!c) return null;
  const model = setting(c.id, "model") || (c.id === "anthropic" ? process.env.HUB_MODEL || "claude-opus-5-5" : "");
  return { id: c.id, name: displayName(c.id), model, kind: c.brain! };
}

export function setBrain(id: string) {
  if (!brainConnectors().some((c) => c.id === id)) throw new Error("That connection can't act as the brain.");
  if (!connected(id)) throw new Error("Connect that provider first.");
  store.write("brain", id);
}

export function hasLLM() {
  return activeBrain() !== null;
}

// One Claude client per key: a key saved in the Connections tab can change at runtime.
const clients = new Map<string, Anthropic>();
function claude() {
  const apiKey = setting("anthropic") ?? "";
  if (!clients.has(apiKey)) clients.set(apiKey, apiKey ? new Anthropic({ apiKey }) : new Anthropic());
  return clients.get(apiKey)!;
}

type Effort = "low" | "medium" | "high";

// ---------- REST helpers for the non-Claude brains ----------

const geminiBase = () => (process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/+$/, "");

class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function rest(name: string, url: string, headers: Record<string, string>, body?: unknown) {
  const res = await userFetch(url, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(180_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const parsed = JSON.parse(text);
      detail = parsed.error?.message ?? parsed.message ?? detail;
    } catch {}
    throw new ApiError(`${name} API error ${res.status}: ${detail}`, res.status);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(`${name} replied with something that isn't JSON. Check the base URL.`, 502);
  }
}

// OpenAI-style chat completions, used by every "compat" brain.
// Every model call is counted for the workspace's Usage page, and whether it worked is noted for the Health page.
async function counted<T>(id: string, isCall: boolean, call: () => Promise<T>, tokens: (response: T) => { in?: number; out?: number } | undefined): Promise<T> {
  try {
    const response = await call();
    if (isCall) { meter("model", id, 1, tokens(response)); noteConnection(id, true); }
    return response;
  } catch (error) {
    if (isCall && !(error instanceof Error && error.name === "AbortError")) noteConnection(id, false, error instanceof Error ? error.message : String(error));
    throw error;
  }
}
function compat(id: string, path: string, body?: unknown) {
  const base = (setting(id, "baseUrl") || connector(id)?.baseUrl || "").replace(/\/+$/, "");
  const token = setting(id);
  return counted(id, path === "/chat/completions", () => rest(displayName(id), `${base}${path}`, token ? { Authorization: `Bearer ${token}` } : {}, body), (r: any) => ({ in: r?.usage?.prompt_tokens, out: r?.usage?.completion_tokens }));
}
const gemini = (path: string, body?: unknown) => counted("gemini", path.includes(":generateContent"), () => rest("Gemini", `${geminiBase()}${path}`, { "x-goog-api-key": setting("gemini")! }, body), (r: any) => ({ in: r?.usageMetadata?.promptTokenCount, out: r?.usageMetadata?.candidatesTokenCount }));
const claudeUsage = (r: { usage?: { input_tokens?: number; output_tokens?: number } }) => ({ in: r.usage?.input_tokens, out: r.usage?.output_tokens });

// Models asked for JSON sometimes wrap it in a code fence or a sentence.
function looseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {}
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object");
  return JSON.parse(text.slice(start, end + 1));
}

function geminiText(response: any): string {
  const blocked = response.promptFeedback?.blockReason;
  if (blocked) throw new Error(`Gemini declined this request (${blocked}).`);
  return (response.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
}

// ---------- Structured output ----------

// One schema-constrained call. Throws on refusal or an unparseable reply so
// callers never treat a non-answer as data.
export async function structured<S extends z.ZodType>(opts: {
  schema: S;
  system: string;
  user: string;
  effort?: Effort;
  maxTokens?: number;
}): Promise<z.infer<S>> {
  const brain = activeBrain();
  if (!brain) throw new Error("No model is connected. Add one in the Connections tab.");

  if (brain.kind === "anthropic") {
    const response = await counted("anthropic", true, () => claude().messages.parse({
      model: brain.model,
      max_tokens: opts.maxTokens ?? 8000,
      system: opts.system,
      messages: [{ role: "user", content: opts.user }],
      output_config: { effort: opts.effort ?? "medium", format: zodOutputFormat(opts.schema) },
    }), claudeUsage);
    if (response.stop_reason === "refusal") throw new Error("Claude declined this request.");
    if (response.stop_reason === "max_tokens") throw new Error("Claude's reply was cut off (max_tokens).");
    if (response.parsed_output == null) throw new Error("Claude returned output that did not match the schema.");
    return response.parsed_output;
  }

  // OpenAI and Gemini: JSON mode plus the schema in the prompt, then validate
  // here. Their native schema features accept different subsets of JSON
  // Schema; validating ourselves keeps one schema definition for all brains.
  const system = `${opts.system}\n\nReply with a single JSON object and nothing else. It must validate against this JSON Schema:\n${JSON.stringify(z.toJSONSchema(opts.schema))}`;
  let text: string;
  if (brain.kind === "compat") {
    const response = await compat(brain.id, "/chat/completions", {
      model: brain.model,
      messages: [{ role: "system", content: system }, { role: "user", content: opts.user }],
      // JSON mode is an OpenAI feature; other providers get the instruction only.
      ...(brain.id === "openai" ? { response_format: { type: "json_object" } } : {}),
    });
    const message = response.choices?.[0]?.message;
    if (message?.refusal) throw new Error(`${brain.name} declined this request: ${message.refusal}`);
    text = message?.content ?? "";
  } else {
    text = geminiText(
      await gemini(`/models/${encodeURIComponent(brain.model)}:generateContent`, {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: opts.user }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    );
  }
  let json: unknown;
  try {
    json = looseJson(text);
  } catch {
    throw new Error(`${brain.name} did not return JSON.`);
  }
  const parsed = opts.schema.safeParse(json);
  if (!parsed.success) throw new Error(`${brain.name} returned JSON that did not match the expected shape.`);
  return parsed.data;
}

// ---------- Tool-using agent loop (the assistant) ----------

export type AgentTool = { name: string; description: string; input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[] } };
export type ChatImage = { type: string; data: string }; // media type and base64 data
export type Turn = { role: "user" | "assistant"; content: string; images?: ChatImage[] };
type RunTool = (name: string, input: Record<string, unknown>) => Promise<string>;
const MAX_TURNS = 12;
const GAVE_UP = "I stopped after too many steps. Check the tabs for what ran.";

/** Thrown when the person stopped the request, so no further model calls are made for it. */
const stopIf = (signal?: AbortSignal) => { if (signal?.aborted) throw new Error("Stopped."); };

export async function runAgent(opts: { system: string; tools: AgentTool[]; history: Turn[]; runTool: RunTool; signal?: AbortSignal; /** Anything the person added while this is running; each call hands over what is new. It is put in front of the model with the next tool results. */ steer?: () => string[]; /** Called with the answer so far, as it is written, where the model can stream. Empty when a new attempt starts. */ onText?: (text: string) => void; /** Let the model search the web and open what it finds. Only Claude has this built in; other models carry on without it. */ web?: boolean }): Promise<string> {
  const brain = activeBrain();
  if (!brain) throw new Error("No model is connected.");
  if (brain.kind === "compat") return compatAgent(brain, opts);
  if (brain.kind === "gemini") return geminiAgent(brain.model, opts);

  const messages: Anthropic.MessageParam[] = opts.history.map((m) => ({
    role: m.role,
    content: m.images?.length
      ? [...m.images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.type as "image/png", data: i.data } })), { type: "text" as const, text: m.content || "(see the attached image)" }]
      : m.content,
  }));
  // Searching the web runs on Anthropic's side: the results come back inside the same answer.
  let web = opts.web === true;
  const webTools = (): Anthropic.ToolUnion[] => (web ? [{ type: "web_search_20260318", name: "web_search", max_uses: 6 }, { type: "web_fetch_20260318", name: "web_fetch", max_uses: 4 }] : []);
  // Sorting through what a search found happens in a workspace on Anthropic's side; a turn that pauses picks it up again by its id.
  let container: string | undefined;
  const sources = new Map<string, string>();
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    stopIf(opts.signal);
    opts.onText?.("");
    const ask = () => counted("anthropic", true, async () => {
      const stream = claude().messages.stream({
        model: brain.model,
        max_tokens: 16000,
        system: opts.system,
        tools: [...opts.tools, ...webTools()],
        output_config: { effort: "medium" },
        messages,
        ...(container ? { container } : {}),
      }, { signal: opts.signal });
      if (opts.onText) stream.on("text", (_delta, soFar) => opts.onText!(soFar));
      return stream.finalMessage();
    }, claudeUsage);
    let response: Anthropic.Message;
    try {
      response = await ask();
    } catch (error) {
      // A model or account without web search: carry on without it rather than fail the whole answer.
      if (!(web && turn === 0 && error instanceof Anthropic.BadRequestError && /web_search|web_fetch/i.test(error.message))) throw error;
      web = false;
      response = await ask();
    }
    if (response.stop_reason === "refusal") return "I can't help with that request.";
    if (response.container?.id) container = response.container.id;
    for (const block of response.content) if (block.type === "text") for (const c of block.citations ?? []) if ("url" in c && c.url) sources.set(c.url, c.title ?? c.url);
    messages.push({ role: "assistant", content: response.content });
    if (response.stop_reason === "pause_turn") continue;
    const calls = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || !calls.length) {
      // An answer written from a search arrives in pieces, one per cited passage, which join back without a break.
      const searched = response.content.some((b) => b.type === "server_tool_use" || (b.type === "text" && b.citations?.length));
      const said = response.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join(searched ? "" : "\n").trim();
      const read = [...sources].slice(0, 8).map(([url, title]) => `- ${title} (${url})`).join("\n");
      return (said + (said && read ? `\n\n**Sources**\n${read}` : "")) || "(no reply)";
    }
    const results: Anthropic.ToolResultBlockParam[] = await Promise.all(
      calls.map(async (call) => {
        try {
          return { type: "tool_result" as const, tool_use_id: call.id, content: await opts.runTool(call.name, call.input as Record<string, unknown>) };
        } catch (error) {
          return { type: "tool_result" as const, tool_use_id: call.id, content: error instanceof Error ? error.message : String(error), is_error: true };
        }
      }),
    );
    messages.push({ role: "user", content: [...results, ...(opts.steer?.() ?? []).map((text) => ({ type: "text" as const, text }))] });
  }
  return GAVE_UP;
}

async function safeTool(runTool: RunTool, name: string, input: Record<string, unknown>) {
  try {
    return await runTool(name, input);
  } catch (error) {
    return JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
  }
}

// OpenAI-style messages; images ride along as data URLs.
const compatTurns = (history: Turn[]) =>
  history.map((m) => ({
    role: m.role,
    content: m.images?.length
      ? [{ type: "text", text: m.content || "(see the attached image)" }, ...m.images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.type};base64,${i.data}` } }))]
      : m.content,
  }));

async function compatAgent(brain: Brain, opts: { system: string; tools: AgentTool[]; history: Turn[]; runTool: RunTool; signal?: AbortSignal; /** Anything the person added while this is running; each call hands over what is new. It is put in front of the model with the next tool results. */ steer?: () => string[]; /** Called with the answer so far, as it is written, where the model can stream. Empty when a new attempt starts. */ onText?: (text: string) => void }) {
  const messages: any[] = [{ role: "system", content: opts.system }, ...compatTurns(opts.history)];
  const tools = opts.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    stopIf(opts.signal);
    let response: any;
    try {
      response = await compat(brain.id, "/chat/completions", { model: brain.model, messages, ...(opts.tools.length ? { tools } : {}) });
    } catch (error) {
      // Some providers reject tool definitions outright. Fall back to a
      // read-only assistant that can see the hub's state but not act on it.
      if (turn === 0 && error instanceof ApiError && [400, 404, 422].includes(error.status)) return readOnlyReply(brain, opts);
      throw error;
    }
    const message = response.choices?.[0]?.message;
    if (!message) throw new Error(`${brain.name} returned no message.`);
    if (message.refusal) return "I can't help with that request.";
    messages.push(message);
    const calls: any[] = message.tool_calls ?? [];
    if (!calls.length) return (message.content ?? "").trim() || "(no reply)";
    for (const call of calls) {
      let input: Record<string, unknown> = {};
      try {
        input = JSON.parse(call.function.arguments || "{}");
      } catch {}
      messages.push({ role: "tool", tool_call_id: call.id, content: await safeTool(opts.runTool, call.function.name, input) });
    }
    for (const text of opts.steer?.() ?? []) messages.push({ role: "user", content: text });
  }
  return GAVE_UP;
}

async function readOnlyReply(brain: Brain, opts: { system: string; history: Turn[]; runTool: RunTool }) {
  const overview = await safeTool(opts.runTool, "get_overview", {});
  const system =
    `${opts.system}\n\nThis model cannot call tools, so in this conversation you cannot start jobs or change anything. ` +
    `Answer from the current state below and tell the user which tab to use for any action.\n\nCurrent state:\n${overview}`;
  const response = await compat(brain.id, "/chat/completions", { model: brain.model, messages: [{ role: "system", content: system }, ...compatTurns(opts.history)] });
  const text = (response.choices?.[0]?.message?.content ?? "").trim();
  return `${text || "(no reply)"}\n\n(${brain.name} can't run actions here, so I can only answer questions. Use the tabs to act.)`;
}

async function geminiAgent(model: string, opts: { system: string; tools: AgentTool[]; history: Turn[]; runTool: RunTool; signal?: AbortSignal; /** Anything the person added while this is running; each call hands over what is new. It is put in front of the model with the next tool results. */ steer?: () => string[]; /** Called with the answer so far, as it is written, where the model can stream. Empty when a new attempt starts. */ onText?: (text: string) => void }) {
  const contents: any[] = opts.history.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content || "(see the attached image)" }, ...(m.images ?? []).map((i) => ({ inlineData: { mimeType: i.type, data: i.data } }))] }));
  const functionDeclarations = opts.tools.map((t) => ({
    name: t.name,
    description: t.description,
    // Gemini rejects an object schema with no properties, so omit it then.
    ...(Object.keys(t.input_schema.properties).length ? { parameters: t.input_schema } : {}),
  }));
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    stopIf(opts.signal);
    const response = await gemini(`/models/${encodeURIComponent(model)}:generateContent`, {
      systemInstruction: { parts: [{ text: opts.system }] },
      contents,
      ...(functionDeclarations.length ? { tools: [{ functionDeclarations }] } : {}),
    });
    const text = geminiText(response);
    const content = response.candidates?.[0]?.content;
    if (!content?.parts?.length) return text.trim() || "(no reply)";
    contents.push(content); // kept whole: its parts can carry thought signatures the API wants back
    const calls = content.parts.filter((p: any) => p.functionCall).map((p: any) => p.functionCall);
    if (!calls.length) return text.trim() || "(no reply)";
    const parts = [];
    for (const call of calls) {
      const result = await safeTool(opts.runTool, call.name, call.args ?? {});
      parts.push({ functionResponse: { name: call.name, ...(call.id ? { id: call.id } : {}), response: { result } } });
    }
    contents.push({ role: "user", parts: [...parts, ...(opts.steer?.() ?? []).map((text) => ({ text }))] });
  }
  return GAVE_UP;
}

// ---------- Connection tests ----------

export async function testBrain(id: string): Promise<string> {
  const c = connector(id);
  if (c?.brain === "anthropic") {
    const page = await claude().models.list({ limit: 5 });
    return `Key works. Models include: ${page.data.map((m) => m.id).join(", ")}.`;
  }
  const want = setting(id, "model");
  let ids: string[];
  try {
    ids =
      c?.brain === "gemini"
        ? ((await gemini("/models")).models ?? []).map((m: any) => String(m.name).replace(/^models\//, ""))
        : ((await compat(id, "/models")).data ?? []).map((m: any) => m.id);
  } catch (error) {
    // Not every provider lists models. Fall back to one tiny real request.
    if (c?.brain !== "compat" || !want || (error instanceof ApiError && error.status === 401)) throw error;
    await compat(id, "/chat/completions", { model: want, messages: [{ role: "user", content: "Reply with the word ok." }] });
    return `Key works and "${want}" answered a test message. (This provider doesn't list its models.)`;
  }
  if (want && ids.length && !ids.includes(want)) return `Key works, but "${want}" is not in this account's model list. Available: ${ids.slice(0, 12).join(", ")}.`;
  return `Key works${want ? ` and "${want}" is available` : ""}. ${ids.length} models visible.`;
}

export function llmError(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return "Anthropic rejected the API key.";
  if (error instanceof Anthropic.RateLimitError) return "Anthropic rate limit hit. Try again shortly.";
  if (error instanceof Anthropic.APIError) return `Anthropic API error ${error.status}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

// ---------- Crest's voice ----------

/** Voices Gemini can speak in. The first is the default. */
export const VOICES = ["Charon", "Kore", "Puck", "Aoede", "Fenrir", "Leda", "Orus", "Zephyr"] as const;
let speechModels: { at: number; key: string; ids: string[] } | null = null;

/** The key's own speech models, cheapest and newest first, so a renamed or retired model does not break the voice. */
async function speechModelIds(): Promise<string[]> {
  if (process.env.GEMINI_TTS_MODEL) return [process.env.GEMINI_TTS_MODEL];
  const key = setting("gemini")!;
  if (speechModels && speechModels.key === key && Date.now() - speechModels.at < 6 * 3600_000) return speechModels.ids;
  let ids: string[] = [];
  try {
    ids = ((await gemini("/models?pageSize=1000")).models ?? []).map((m: any) => String(m.name).replace(/^models\//, "")).filter((id: string) => /tts/i.test(id));
  } catch {}
  const version = (id: string) => Number(id.match(/(\d+(?:\.\d+)?)/)?.[1] ?? 0);
  ids.sort((a, b) => Number(/flash/.test(b)) - Number(/flash/.test(a)) || version(b) - version(a));
  if (!ids.length) ids = ["gemini-2.5-flash-preview-tts"];
  speechModels = { at: Date.now(), key, ids };
  return ids;
}

/** Sound as a WAV file from the raw samples Gemini returns (16-bit, one channel). */
function wav(pcm: Buffer, rate: number) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + pcm.length, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

export const canSpeak = () => Boolean(setting("gemini"));

/** Says a short text aloud with a Gemini voice. Returns a WAV file as base64, or null when no Gemini key is connected. */
export async function speech(text: string, voice?: string): Promise<{ audio: string; type: string; model: string } | null> {
  if (!canSpeak()) return null;
  const say = text.replace(/\s+/g, " ").trim().slice(0, 1500);
  if (!say) return null;
  const voiceName = (VOICES as readonly string[]).includes(voice ?? "") ? voice! : VOICES[0];
  let last: unknown;
  for (const model of (await speechModelIds()).slice(0, 3)) {
    try {
      const out = await gemini(`/models/${encodeURIComponent(model)}:generateContent`, {
        contents: [{ parts: [{ text: `Say this in a calm, warm, natural voice: ${say}` }] }],
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } },
      });
      const part = (out?.candidates?.[0]?.content?.parts ?? []).find((p: any) => p?.inlineData?.data);
      if (!part) throw new Error("Gemini returned no sound.");
      const mime = String(part.inlineData.mimeType ?? "");
      const data = Buffer.from(part.inlineData.data, "base64");
      // Raw samples need a header before a browser will play them; anything already a file goes as it is.
      if (/L16|pcm/i.test(mime) || !mime) return { audio: wav(data, Number(mime.match(/rate=(\d+)/)?.[1] ?? 24000)).toString("base64"), type: "audio/wav", model };
      return { audio: part.inlineData.data, type: mime.split(";")[0], model };
    } catch (error) {
      last = error;
      // A model this key cannot use: drop it so the next answer goes straight to one that works.
      if (speechModels && speechModels.ids.length > 1) speechModels.ids = speechModels.ids.filter((id) => id !== model);
    }
  }
  throw last instanceof Error ? last : new Error("The voice could not be made.");
}

/** Writes down what is said in a short recording, with the connected Gemini key. For browsers that cannot turn speech into words themselves. */
export async function heard(audio: string, type: string, lang = ""): Promise<string | null> {
  if (!canSpeak()) return null;
  const model = process.env.GEMINI_HEAR_MODEL || setting("gemini", "model") || "gemini-2.5-flash";
  const out = await gemini(`/models/${encodeURIComponent(model)}:generateContent`, {
    contents: [{ parts: [{ inlineData: { mimeType: type || "audio/wav", data: audio } }, { text: `Write down exactly what the person says in this recording${lang ? ` (they most likely speak ${lang})` : ""}. Give only their words, with normal punctuation. If nobody says anything, answer with the single word NOTHING.` }] }],
    generationConfig: { temperature: 0 },
  });
  const text = geminiText(out).trim().replace(/^["“]|["”]$/g, "");
  return /^NOTHING\.?$/i.test(text) ? "" : text;
}
