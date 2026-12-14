import crypto from "node:crypto";
import * as store from "./store";
import { PUBLIC_DEMO, currentWorkspace } from "./session";
import { derivedKey, hasSecret } from "./secrets";

// Every external system the hub can talk to, and the credentials each needs.
// `built` connectors have code behind them. The rest are listed so people can
// see where their stack fits; until a native adapter exists they connect
// through the "Other" entry of their group.
// `hidden` fields are filled by an authorization step, never typed in a form.
type Field = { key: string; label: string; secret?: boolean; placeholder?: string; env?: string; optional?: boolean; hidden?: boolean; /** A fixed list to pick from instead of typing. */ options?: { value: string; label: string }[] };
export type Category = "Brain (LLM)" | "Platforms" | "Video and images" | "Music and voice" | "Team chat";
export type Connector = {
  id: string;
  name: string;
  category: Category;
  built: boolean;
  use: string;
  fields: Field[];
  testable?: boolean;
  /** "Other": the catch-all entry of its category. */
  other?: boolean;
  /** How the brain talks to it. compat = OpenAI-style chat completions. */
  brain?: "anthropic" | "gemini" | "compat";
  baseUrl?: string;
  /** Needs a "sign in and approve" step after the app keys are saved. */
  oauth?: "youtube" | "tiktok";
  /** No connector is needed or possible: how the tool's work gets in instead. */
  via?: string;
};

const key = (label: string, env: string, placeholder = ""): Field => ({ key: "token", label, secret: true, env, placeholder });

// A model served over the OpenAI-style chat completions API. Most hosted LLMs
// are, so one code path covers them; the base URL stays editable.
const compat = (id: string, name: string, baseUrl: string, envPrefix: string, note = ""): Connector => ({
  id,
  name,
  category: "Brain (LLM)",
  built: true,
  testable: true,
  brain: "compat",
  baseUrl,
  use: `Brain option.${note ? ` ${note}` : ""}`,
  fields: [
    key("API key", `${envPrefix}_API_KEY`),
    { key: "model", label: "Model id", env: `${envPrefix}_MODEL` },
    { key: "baseUrl", label: "Base URL", placeholder: baseUrl, env: `${envPrefix}_BASE_URL`, optional: true },
  ],
});

// What a sign-in step fills in. Never typed in a form.
const signedIn: Field[] = [
  { key: "accessToken", label: "Access token", secret: true, hidden: true },
  { key: "refreshToken", label: "Refresh token", secret: true, hidden: true, optional: true },
  { key: "tokenExpiresAt", label: "Token expires", hidden: true, optional: true },
  { key: "expiresAt", label: "Sign-in expires", hidden: true, optional: true },
  { key: "accountName", label: "Account", hidden: true, optional: true },
  { key: "accountId", label: "Account id", hidden: true, optional: true },
  { key: "scope", label: "What was allowed", hidden: true, optional: true },
];

// ---- Platforms: the accounts Ripple posts to, reads results from and answers comments on.
const PLATFORM_TOOLS: Connector[] = [
  {
    id: "tiktok",
    name: "TikTok",
    category: "Platforms",
    built: true,
    testable: true,
    oauth: "tiktok",
    use: "Posts videos to your TikTok account and reads their views, likes, comments and shares. Needs an app from developers.tiktok.com with Login Kit and the Content Posting API (Direct Post) added. Until TikTok has audited the app, everything it posts is private to the account; that is TikTok's rule, not a setting here. TikTok gives apps no way to read or answer comments.",
    fields: [{ key: "clientId", label: "Client key", env: "TIKTOK_CLIENT_KEY" }, { key: "clientSecret", label: "Client secret", secret: true, env: "TIKTOK_CLIENT_SECRET" }, { key: "verifyName", label: "Site verification file name", placeholder: "tiktokAbC123.txt", optional: true }, { key: "verifyText", label: "Site verification file contents", placeholder: "tiktok-developers-site-verification=...", optional: true }, ...signedIn],
  },
  {
    id: "meta",
    name: "Meta (Instagram and Facebook Page)",
    category: "Platforms",
    built: true,
    testable: true,
    use: "Posts Reels to the Instagram business account and videos to the Facebook Page it is linked to, reads their numbers, and reads and answers comments. Use a long-lived Page access token with pages_manage_posts, pages_read_engagement, pages_manage_engagement, instagram_content_publish and instagram_manage_comments.",
    fields: [
      key("Page access token", "META_PAGE_TOKEN"),
      { key: "pageId", label: "Facebook Page ID" },
      { key: "instagramId", label: "Instagram account ID (for Reels)", optional: true },
    ],
  },
  {
    id: "youtube",
    name: "YouTube",
    category: "Platforms",
    built: true,
    testable: true,
    oauth: "youtube",
    use: "Uploads videos to your channel (a vertical video up to three minutes is shown as a Short), reads views, likes and comments, and answers comments. Needs an OAuth client (type: Web application) from a Google Cloud project with the YouTube Data API v3 switched on. Google keeps uploads from unverified projects private until the project passes its audit.",
    fields: [{ key: "clientId", label: "OAuth client ID", env: "YOUTUBE_CLIENT_ID" }, { key: "clientSecret", label: "OAuth client secret", secret: true, env: "YOUTUBE_CLIENT_SECRET" }, ...signedIn],
  },
  {
    id: "x",
    name: "X (Twitter)",
    category: "Platforms",
    built: true,
    testable: true,
    use: "Posts to X with or without a video, reads the numbers and answers replies. Uses the four keys from your app in the X developer portal, with Read and Write permission. Reading replies needs an X API plan that includes search.",
    fields: [
      { key: "apiKey", label: "API key (consumer key)", secret: true },
      { key: "apiSecret", label: "API key secret", secret: true },
      { key: "accessToken", label: "Access token", secret: true },
      { key: "accessSecret", label: "Access token secret", secret: true },
    ],
  },
];

// ---- Video and images: the generators the Studio and Crest make things with.
const VIDEO_TOOLS: Connector[] = [
  {
    id: "higgsfield",
    name: "Higgsfield",
    category: "Video and images",
    built: true,
    testable: true,
    use: "Stylised videos and pictures. You choose which Higgsfield model each uses; every generation spends credits on your Higgsfield plan.",
    fields: [{ key: "token", label: "API key", secret: true, placeholder: "Paste the whole key as Higgsfield shows it" }, { key: "keyId", label: "API key ID (only if Higgsfield gave you an ID and a secret separately)", secret: true, optional: true }, { key: "videoModel", label: "Video model path", placeholder: "From Higgsfield's API docs", optional: true }, { key: "imageModel", label: "Image model path", optional: true }],
  },
  {
    id: "runway",
    name: "Runway",
    category: "Video and images",
    built: true,
    testable: true,
    use: "Videos from a description, or from a picture in your library as the first frame.",
    fields: [key("API key", "RUNWAYML_API_SECRET", "key_..."), { key: "videoModel", label: "Model for video from text", placeholder: "gen4.5", optional: true }, { key: "imageVideoModel", label: "Model for video from a picture", placeholder: "gen4_turbo", optional: true }],
  },
  {
    id: "veo",
    name: "Google Veo (Gemini API)",
    category: "Video and images",
    built: true,
    testable: true,
    use: "Videos with Google's Veo model, and pictures with its image model, on one Gemini API key. Video needs billing switched on for the key. Enter the Veo model your key has access to; Google renames them with each release.",
    fields: [key("Gemini API key", "GEMINI_MEDIA_API_KEY"), { key: "videoModel", label: "Video model (Veo)", placeholder: "veo-3.0-generate-001", optional: true }, { key: "model", label: "Image model", placeholder: "gemini-2.5-flash-image", optional: true }],
  },
  {
    id: "openai-media",
    name: "OpenAI (Sora and images)",
    category: "Video and images",
    built: true,
    testable: true,
    use: "Short videos with Sora, and pictures from a description or from your uploads.",
    fields: [key("API key", "OPENAI_MEDIA_API_KEY"), { key: "videoModel", label: "Video model", placeholder: "sora-2", optional: true }, { key: "imageModel", label: "Image model", placeholder: "gpt-image-1", optional: true }],
  },
  {
    id: "synthesia",
    name: "Synthesia",
    category: "Video and images",
    built: true,
    testable: true,
    use: "A presenter video from a script. What you type is what the presenter says. The key needs the \"Legacy (v2)\" scope set to Access, which Synthesia offers on plans with API access.",
    fields: [key("API key", "SYNTHESIA_API_KEY"), { key: "avatar", label: "Avatar ID", placeholder: "anna_costume1_cameraA", optional: true }, { key: "background", label: "Background", placeholder: "off_white", optional: true }, { key: "test", label: "Test mode (free, watermarked): type yes", optional: true }],
  },
  { id: "kling", name: "Kling, Luma, Pika and others", category: "Video and images", built: false, via: "No connector of their own yet. Any generator with an API works through \"Other video or image tool\": put a small workflow in front of it that takes a prompt and answers with the file.", use: "More video generators.", fields: [] },
  {
    id: "media-other",
    name: "Other video or image tool",
    category: "Video and images",
    built: true,
    other: true,
    use: "Any other generator, through an address of your own (a workflow or small script in front of the tool).",
    fields: [{ key: "name", label: "Name", placeholder: "What to call it", optional: true }, { key: "url", label: "Endpoint URL", placeholder: "https://your-workflow.example.com/webhook/generate" }, { key: "token", label: "Bearer token", secret: true, optional: true }],
  },
];

// ---- Music and voice: soundtracks and voice-overs to lay under a video.
const SOUND_TOOLS: Connector[] = [
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    category: "Music and voice",
    built: true,
    testable: true,
    use: "Music from a description, and voice-overs read from a script in a voice you choose.",
    fields: [key("API key", "ELEVENLABS_API_KEY"), { key: "voiceId", label: "Voice ID for voice-overs", placeholder: "From your ElevenLabs voice library", optional: true }],
  },
  {
    id: "stability",
    name: "Stable Audio (Stability AI)",
    category: "Music and voice",
    built: true,
    testable: true,
    use: "Music and sound from a description, up to about three minutes.",
    fields: [key("API key", "STABILITY_API_KEY", "sk-...")],
  },
  { id: "suno", name: "Suno, Udio and others", category: "Music and voice", built: false, via: "These have no public API to connect. Download the track and upload it in the Studio, or reach a tool that has an API through \"Other music tool\".", use: "More music generators.", fields: [] },
  {
    id: "music-other",
    name: "Other music tool",
    category: "Music and voice",
    built: true,
    other: true,
    use: "Any other music or voice generator, through an address of your own.",
    fields: [{ key: "name", label: "Name", placeholder: "What to call it", optional: true }, { key: "url", label: "Endpoint URL", placeholder: "https://your-workflow.example.com/webhook/music" }, { key: "token", label: "Bearer token", secret: true, optional: true }],
  },
];

export const CONNECTORS: Connector[] = [
  // ---- Brain
  {
    id: "anthropic",
    name: "Claude (Anthropic)",
    category: "Brain (LLM)",
    built: true,
    testable: true,
    brain: "anthropic",
    use: "Brain option.",
    fields: [key("API key", "ANTHROPIC_API_KEY", "sk-ant-..."), { key: "model", label: "Model id", placeholder: "claude-opus-5-5", env: "HUB_MODEL", optional: true }],
  },
  compat("openai", "OpenAI (ChatGPT models)", "https://api.openai.com/v1", "OPENAI"),
  {
    id: "gemini",
    name: "Gemini (Google)",
    category: "Brain (LLM)",
    built: true,
    testable: true,
    brain: "gemini",
    use: "Brain option.",
    fields: [key("API key", "GEMINI_API_KEY"), { key: "model", label: "Model id", env: "GEMINI_MODEL" }],
  },
  compat("perplexity", "Perplexity", "https://api.perplexity.ai", "PERPLEXITY", "Web-grounded answers. If it can't call tools, the assistant answers questions but can't run actions."),
  compat("mistral", "Mistral", "https://api.mistral.ai/v1", "MISTRAL"),
  compat("xai", "Grok (xAI)", "https://api.x.ai/v1", "XAI"),
  compat("deepseek", "DeepSeek", "https://api.deepseek.com/v1", "DEEPSEEK"),
  compat("groq", "Groq", "https://api.groq.com/openai/v1", "GROQ"),
  compat("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "OPENROUTER", "One key for many models."),
  compat("together", "Together AI", "https://api.together.xyz/v1", "TOGETHER"),
  {
    id: "llm-other",
    name: "Other LLM",
    category: "Brain (LLM)",
    built: true,
    testable: true,
    other: true,
    brain: "compat",
    use: "Any model with an OpenAI-style chat completions API: a specialist provider, a company gateway, or a local server such as Ollama or LM Studio.",
    fields: [
      { key: "name", label: "Name", placeholder: "e.g. internal gateway", optional: true },
      { key: "baseUrl", label: "Base URL", placeholder: "https://api.example.com/v1" },
      { key: "token", label: "API key", secret: true, optional: true },
      { key: "model", label: "Model id" },
    ],
  },

  ...PLATFORM_TOOLS,
  ...VIDEO_TOOLS,
  ...SOUND_TOOLS,

  {
    id: "slack",
    name: "Slack",
    category: "Team chat",
    built: true,
    testable: true,
    use: "Sends notifications to a channel: a post that failed, a comment that needs a person, what Crest answered on its own. With the signing secret and the events address set up, people can also ask Crest questions in Slack.",
    fields: [key("Bot token", "SLACK_BOT_TOKEN", "xoxb-..."), { key: "channel", label: "Channel for notifications", placeholder: "#social or a channel ID" }, { key: "signingSecret", label: "Signing secret (to ask Crest in Slack)", secret: true, optional: true }],
  },
];

export const connector = (id: string) => CONNECTORS.find((c) => c.id === id);

type Saved = Record<string, { values: Record<string, string>; updatedAt: string }>;

// Values are AES-256-GCM encrypted at rest when HUB_SECRET is set.
function seal(text: string) {
  if (!hasSecret()) return `plain:${text}`;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", derivedKey("encryption"), iv);
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return `enc:${[iv, cipher.getAuthTag(), data].map((b) => b.toString("base64")).join(":")}`;
}

export { seal as sealSecret, open as openSecret };

function open(sealed: string): string | undefined {
  if (sealed.startsWith("plain:")) return sealed.slice(6);
  if (!hasSecret()) return undefined; // encrypted earlier, key no longer available
  try {
    const [iv, tag, data] = sealed.slice(4).split(":").map((b) => Buffer.from(b, "base64"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", derivedKey("encryption"), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}

// The public demo has no login, so it never stores or uses anyone's keys.
// Every connection belongs to the workspace: the whole team posts as the same
// accounts and makes things with the same tools.
const COMPANY_TOOLS: Category[] = ["Brain (LLM)", "Platforms", "Video and images", "Music and voice", "Team chat"];
const teammate = () => currentWorkspace().includes("~");
/** True for a tool every teammate uses through the company's own connection. */
export const companyTool = (id: string) => { const c = CONNECTORS.find((x) => x.id === id); return Boolean(c && COMPANY_TOOLS.includes(c.category)); };
const pick = <T,>(all: Record<string, T>, company: boolean) => Object.fromEntries(Object.entries(all).filter(([id]) => companyTool(id) === company));
const saved = (): Saved => {
  if (PUBLIC_DEMO) return {};
  const own = store.read<Saved>("connections", {});
  return teammate() ? { ...pick(own, false), ...pick(store.read<Saved>("connections", {}, store.companyOf(currentWorkspace())), true) } : own;
};
/** Saves connections. From a teammate's environment only their own are written: the company's stay where the owner keeps them. */
const keep = (all: Saved) => store.write("connections", teammate() ? pick(all, false) : all);
const ownOnly = (id: string) => { if (teammate() && companyTool(id)) throw new Error("This is one of the company's connections. Only the owner or an admin can change it."); };

// ---------- Pausing ----------
// A paused connection keeps its keys but is not used: everything that asks whether it is connected, or
// for its key, is told no. That lets someone rest one tool and lean on another without typing keys again.
const paused = (): string[] => {
  if (PUBLIC_DEMO) return [];
  const own = store.read<string[]>("connections-paused", []);
  return teammate() ? [...own.filter((id) => !companyTool(id)), ...store.read<string[]>("connections-paused", [], store.companyOf(currentWorkspace())).filter(companyTool)] : own;
};
export const isPaused = (id: string) => paused().includes(id);
export function pauseConnection(id: string, on: boolean) {
  if (PUBLIC_DEMO) return;
  if (!connector(id)?.built) throw new Error("That tool has no connection to pause.");
  ownOnly(id);
  store.write("connections-paused", (on ? [...new Set([...paused(), id])] : paused().filter((p) => p !== id)).filter((p) => !teammate() || !companyTool(p)));
}

/** A connector setting: a value saved in the Connections tab wins, then the environment. Nothing while the connection is paused. */
export function setting(id: string, fieldKey = "token"): string | undefined {
  return isPaused(id) ? undefined : storedSetting(id, fieldKey);
}
/** The setting whether or not the connection is paused. Only for showing and editing the connection itself. */
export function storedSetting(id: string, fieldKey = "token"): string | undefined {
  const stored = saved()[id]?.values[fieldKey];
  const value = stored ? open(stored) : undefined;
  if (value) return value;
  const env = connector(id)?.fields.find((f) => f.key === fieldKey)?.env;
  if (env && process.env[env]) return process.env[env];
  return undefined;
}

export function connected(id: string) {
  return !isPaused(id) && hasKeys(id);
}
/** Whether everything the connection needs is filled in, paused or not. */
function hasKeys(id: string) {
  const c = connector(id);
  if (!c?.built) return false;
  if (id === "anthropic" && process.env.ANTHROPIC_AUTH_TOKEN && !PUBLIC_DEMO) return true;
  return c.fields.filter((f) => !f.optional).every((f) => Boolean(storedSetting(id, f.key)));
}

/** The user's own name for an "Other" connector, else the catalog name. */
export function displayName(id: string) {
  const c = connector(id);
  return (c?.other && setting(id, "name")) || c?.name || id;
}

const mask = (value: string, secret?: boolean) => (secret ? `••••${value.slice(-4)}` : value);

export function describeConnections() {
  const all = saved();
  return {
    locked: PUBLIC_DEMO,
    encrypted: hasSecret(),
    connectors: CONNECTORS.map((c) => ({
      ...c,
      label: displayName(c.id),
      // Shown as connected while paused, so it stays on the board with its keys; `paused` says it is not in use.
      connected: hasKeys(c.id),
      company: teammate() && companyTool(c.id),
      paused: isPaused(c.id),
      updatedAt: all[c.id]?.updatedAt,
      authorization: c.oauth
        ? { authorized: Boolean(storedSetting(c.id, "accessToken")), as: storedSetting(c.id, "accountName") ?? "", expiresAt: storedSetting(c.id, "expiresAt") ?? "", ready: Boolean(storedSetting(c.id, "clientId") && storedSetting(c.id, "clientSecret")) }
        : undefined,
      fields: c.fields.filter((f) => !f.hidden).map((f) => {
        const own = all[c.id]?.values[f.key];
        const value = storedSetting(c.id, f.key);
        return { ...f, env: undefined, source: own ? "saved" : value ? "environment" : null, shown: value ? mask(value, f.secret) : "" };
      }),
    })),
  };
}

export function webUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`"${value}" is not a web address. Use a full link starting with https://`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("The address must start with https:// (or http:// for a local tool).");
  return url.toString();
}

export function saveConnection(id: string, values: Record<string, unknown>) {
  if (PUBLIC_DEMO) throw new Error("Connections are switched off in the public demo. Keys are never saved here.");
  const c = connector(id);
  ownOnly(id);
  if (!c?.built) throw new Error("That tool has no native connector yet. Use the Other option in its group, or a workflow tool.");
  const all = saved();
  const next = { ...(all[id]?.values ?? {}) };
  for (const field of c.fields) {
    if (field.hidden) continue; // set only by an authorization step
    const raw = values[field.key];
    if (raw === undefined) continue; // untouched: keep what is stored
    const text = String(raw).trim();
    if (!text) delete next[field.key];
    else next[field.key] = seal(field.key === "url" || field.key === "baseUrl" ? webUrl(text) : text);
  }
  all[id] = { values: next, updatedAt: new Date().toISOString() };
  keep(all);
}

/** Stores what an authorization step returned (tokens, account). Not reachable from the connection form. */
export function saveAuthorization(id: string, values: Record<string, string>) {
  if (PUBLIC_DEMO) throw new Error("Connections are switched off in the public demo.");
  const c = connector(id);
  const all = saved();
  const next = { ...(all[id]?.values ?? {}) };
  for (const field of c?.fields ?? []) if (field.hidden && values[field.key] !== undefined) next[field.key] = seal(values[field.key]);
  all[id] = { values: next, updatedAt: new Date().toISOString() };
  keep(all);
}

export function removeConnection(id: string) {
  if (PUBLIC_DEMO) return;
  ownOnly(id);
  const all = saved();
  delete all[id];
  keep(all);
  if (isPaused(id)) pauseConnection(id, false);
}
