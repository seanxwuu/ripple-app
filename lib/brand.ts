import * as store from "./store";

// Who is posting: the brand (one per workspace) and a profile for each
// platform it posts to. Everything Crest writes starts from these, so a
// caption for TikTok and one for YouTube sound like the same brand speaking
// in two different rooms.

export const PLATFORMS = ["tiktok", "instagram", "youtube", "facebook", "x"] as const;
export type Platform = (typeof PLATFORMS)[number];
export const PLATFORM_NAMES: Record<Platform, string> = { tiktok: "TikTok", instagram: "Instagram Reels", youtube: "YouTube Shorts", facebook: "Facebook", x: "X" };
/** What each platform is for, as the person sees it on its profile card. */
export const PLATFORM_FORMATS: Record<Platform, string> = {
  tiktok: "Vertical video, up to 10 minutes. The caption carries the hashtags.",
  instagram: "Vertical video as a Reel, or a JPEG picture. Links in captions can't be tapped.",
  youtube: "Vertical video up to 3 minutes is shown as a Short. Needs a title.",
  facebook: "Video or picture on your Page, or a text post with a link.",
  x: "280 characters. Video, picture or text.",
};

export type Brand = {
  name: string;
  /** What the channel is about, in the brand's own words. */
  about: string;
  audience: string;
  /** How the brand sounds everywhere. */
  voice: string;
  /** A link captions may point to (a site, a link-in-bio page). */
  link: string;
  /** Posting times are worked out, and shown, in this time zone. */
  timeZone: string;
  updatedAt?: string;
};

export type Profile = {
  /** The account's handle on that platform, without the @. */
  handle: string;
  /** How this platform's captions differ from the brand's usual voice. */
  style: string;
  /** Hashtags that always go on, space separated. */
  hashtags: string;
  /** How many more hashtags Crest may add per post. */
  maxHashtags: number;
  /** Who can see a new post: only used where the platform lets an app choose (TikTok, YouTube). */
  privacy: "public" | "unlisted" | "private";
  /** Facebook only: post videos as Reels instead of ordinary Page videos. */
  reel?: boolean;
};

const DEFAULT_BRAND: Brand = { name: "", about: "", audience: "", voice: "", link: "", timeZone: "America/Los_Angeles" };
const DEFAULT_PROFILE: Record<Platform, Profile> = {
  tiktok: { handle: "", style: "", hashtags: "", maxHashtags: 5, privacy: "public" },
  instagram: { handle: "", style: "", hashtags: "", maxHashtags: 8, privacy: "public" },
  youtube: { handle: "", style: "", hashtags: "#Shorts", maxHashtags: 3, privacy: "public" },
  facebook: { handle: "", style: "", hashtags: "", maxHashtags: 2, privacy: "public", reel: false },
  x: { handle: "", style: "", hashtags: "", maxHashtags: 1, privacy: "public" },
};

export function httpUrl(value: unknown): string | null {
  try {
    const url = new URL(String(value).trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function validTimeZone(value: unknown): string | null {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: String(value) }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export const getBrand = (): Brand => ({ ...DEFAULT_BRAND, ...store.read<Partial<Brand>>("brand", {}) });

export function saveBrand(input: Record<string, unknown>): Brand {
  const before = getBrand();
  const text = (key: keyof Brand, max: number) => (input[key] === undefined ? String(before[key] ?? "") : String(input[key] ?? "").trim().slice(0, max));
  const rawLink = text("link", 400);
  const link = rawLink ? httpUrl(/^https?:\/\//i.test(rawLink) ? rawLink : `https://${rawLink}`) : "";
  if (link === null) throw new Error("The link must be a web address, like https://yoursite.com");
  const timeZone = input.timeZone === undefined ? before.timeZone : validTimeZone(input.timeZone);
  if (!timeZone) throw new Error("Pick a time zone from the list.");
  const next: Brand = { name: text("name", 80), about: text("about", 2000), audience: text("audience", 1500), voice: text("voice", 1500), link, timeZone, updatedAt: new Date().toISOString() };
  store.write("brand", next);
  return next;
}

export function getProfiles(): Record<Platform, Profile> {
  const saved = store.read<Partial<Record<Platform, Partial<Profile>>>>("profiles", {});
  return Object.fromEntries(PLATFORMS.map((p) => [p, { ...DEFAULT_PROFILE[p], ...(saved[p] ?? {}) }])) as Record<Platform, Profile>;
}
export const getProfile = (platform: Platform) => getProfiles()[platform];

/** "#one two, #three" → "#one #two #three": letters, numbers and underscores only, no repeats. */
export function cleanHashtags(raw: unknown, max = 30): string {
  const tags = String(raw ?? "").split(/[\s,]+/).map((t) => t.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "")).filter(Boolean);
  return [...new Set(tags.map((t) => `#${t}`))].slice(0, max).join(" ");
}

export function saveProfile(platform: string, input: Record<string, unknown>): Profile {
  if (!PLATFORMS.includes(platform as Platform)) throw new Error("There is no profile for that platform.");
  const all = getProfiles();
  const before = all[platform as Platform];
  const privacy = ["public", "unlisted", "private"].includes(String(input.privacy)) ? (input.privacy as Profile["privacy"]) : before.privacy;
  const next: Profile = {
    handle: input.handle === undefined ? before.handle : String(input.handle).trim().replace(/^@+/, "").slice(0, 60),
    style: input.style === undefined ? before.style : String(input.style).trim().slice(0, 1200),
    hashtags: input.hashtags === undefined ? before.hashtags : cleanHashtags(input.hashtags),
    maxHashtags: input.maxHashtags === undefined ? before.maxHashtags : Math.min(Math.max(Math.round(Number(input.maxHashtags)) || 0, 0), 30),
    privacy,
    ...(platform === "facebook" ? { reel: input.reel === undefined ? Boolean(before.reel) : input.reel === true } : {}),
  };
  store.write("profiles", { ...all, [platform]: next });
  return next;
}

/** The brand and one platform's profile as lines for a prompt. */
export function brandBrief(platform?: Platform): string {
  const b = getBrand();
  const p = platform ? getProfile(platform) : null;
  return [
    b.name && `Brand: ${b.name}`,
    b.about && `What the channel is about: ${b.about}`,
    b.audience && `Who watches: ${b.audience}`,
    b.voice && `How the brand sounds: ${b.voice}`,
    b.link && `Link captions may point to: ${b.link}`,
    p?.handle && `Handle on ${PLATFORM_NAMES[platform!]}: @${p.handle}`,
    p?.style && `On ${PLATFORM_NAMES[platform!]} specifically: ${p.style}`,
  ].filter(Boolean).join("\n");
}
