import * as store from "./store";
import { fetchPage, type Anchor } from "./fetch-text";
import { documentText } from "./doc-text";
import { brandBrief, getBrand, httpUrl } from "./brand";
import { hasLLM, runAgent, structured } from "./llm";
import { z } from "zod";
import { currentWorkspace, PUBLIC_DEMO } from "./session";
import { createHash } from "crypto";

// Crest's company sources: links, files and pictures the team has approved
// as the truth about the company (the website, marketing material, wording
// pillars, pricing, case studies). Crest answers and drafts from these, so
// it does not make things up. Each source is kept as plain text; pictures are
// read once by the connected model and kept as its description.

/**
 * How a source is filed once it has been read through: what it is, whether it is about something
 * the company itself sells, whether it carries a sales offer (a POC, pilot, trial, proposal), and
 * what it covers. Crest uses this to go straight to the right source, and people to find things.
 */
export const SOURCE_TYPES = ["product", "pitch", "case_study", "pricing", "company", "competitor", "process", "reference", "other"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];
export type Filing = { type: SourceType; ours: "ours" | "third_party" | "unclear"; pitch: boolean; pitchWhy?: string; topics: string[]; summary: string; by: "model" | "rules" | "person"; at: string };
export type Source = { id: string; kind: "link" | "file" | "image" | "note"; name: string; url?: string; chars: number; at: string; addedBy?: string; truncated?: boolean; error?: string; /** A fingerprint of the words, to spot the same thing added twice. */ fp?: string; /** A fingerprint of the picture itself, for pictures. */ pic?: string; filed?: Filing; /** The page whose links led here, when a link was added along with what it links to. */ via?: string; /** The words the source uses most, so the right sources can be picked without opening every one. */ terms?: string[] };

const MAX_SOURCES = 600;
const MAX_CHARS = 40_000; // per source
const index = () => store.read<Source[]>("knowledge", []);
const textOf = (id: string) => store.read<string>(`knowledge-${id}`, "");

/** The list as people see it; the per-source word lists stay on the server. */
export const listSources = () => index().map(({ terms: _terms, fp: _fp, pic: _pic, ...s }) => s);

// ---------- The same thing twice ----------
// A link is the same link whatever its capitals, "www.", tracking tags or trailing slash. Words are the
// same words whatever their spacing. Adding either again brings the existing source up to date instead of making a second one.

export function sameLink(raw: string): string {
  try {
    const u = new URL(raw);
    for (const key of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_|ref$|source$)/i.test(key)) u.searchParams.delete(key);
    u.searchParams.sort();
    const query = u.searchParams.toString();
    return `${u.host.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "") || ""}${query ? `?${query}` : ""}`;
  } catch { return raw.trim().toLowerCase().replace(/#.*$/, "").replace(/\/+$/, ""); }
}
const fingerprint = (text: string) => { const t = text.toLowerCase().replace(/\s+/g, " ").trim(); return t.length < 20 ? "" : createHash("sha1").update(t).digest("hex"); };
/** Sources from before fingerprints were kept get theirs here, once. */
function withPrints(): Source[] {
  const all = index();
  if (all.every((s) => s.fp !== undefined)) return all;
  const filled = all.map((s) => (s.fp !== undefined ? s : { ...s, fp: fingerprint(textOf(s.id)) }));
  store.write("knowledge", filled);
  return filled;
}
/** Groups of sources that are the same link or carry the same words. The first of each group is the one worth keeping. */
export function duplicates() {
  const all = withPrints();
  const group = new Map<string, Source[]>();
  const seen = new Map<string, string>();
  for (const s of all) {
    const keys = [s.url ? `l:${sameLink(s.url)}` : "", s.fp ? `t:${s.fp}` : ""].filter(Boolean);
    const home = keys.map((k) => seen.get(k)).find(Boolean) ?? keys[0] ?? `i:${s.id}`;
    for (const k of keys) if (!seen.has(k)) seen.set(k, home);
    group.set(home, [...(group.get(home) ?? []), s]);
  }
  const worth = (s: Source) => (s.error ? 0 : 4) + (s.filed?.by === "person" ? 2 : s.filed ? 1 : 0);
  const groups = [...group.values()].filter((g) => g.length > 1).map((g) => g.sort((a, b) => worth(b) - worth(a) || Date.parse(b.at) - Date.parse(a.at)));
  return { groups, extra: groups.reduce((n, g) => n + g.length - 1, 0) };
}
/** Keeps the best of each group and takes out the rest. */
export function removeDuplicates() {
  const gone = duplicates().groups.flatMap((g) => g.slice(1).map((s) => s.id));
  store.write("knowledge", index().filter((s) => !gone.includes(s.id)));
  for (const id of gone) store.remove(`knowledge-${id}`);
  return { removed: gone.length };
}

function put(source: Omit<Source, "id" | "at" | "chars">, text: string, given?: string, later = false): Source & { already?: boolean } {
  if (PUBLIC_DEMO) throw new Error("Sources are not kept in the public demo.");
  const print = fingerprint(text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_CHARS));
  // The very same words are already a source: that one stands, and no second copy is made.
  if (!given && print) { const twin = withPrints().find((s) => s.fp === print); if (twin) return { ...twin, already: true }; }
  const id = given ?? store.id("src");
  const all = index().filter((s) => s.id !== id);
  if (all.length >= MAX_SOURCES) throw new Error(`Up to ${MAX_SOURCES} sources. Remove some first.`);
  const clean = text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const saved: Source = { ...source, terms: keyTerms(clean), fp: fingerprint(clean.slice(0, MAX_CHARS)), id, at: new Date().toISOString(), chars: Math.min(clean.length, MAX_CHARS), truncated: clean.length > MAX_CHARS || source.truncated || undefined };
  store.write(`knowledge-${id}`, clean.slice(0, MAX_CHARS));
  store.write("knowledge", [saved, ...all]);
  // New words are read through and filed in the background; the list shows it as soon as it is done.
  if (clean && !later) fileLater([id], clean);
  return saved;
}

// ---------- Reading a source through and filing it ----------

// Words that mark a sales offer. They are looked for across the whole text, so an offer on page 30 is not missed.
const OFFER = /\b(POC|PoC|proof[- ]of[- ]concept|pilot|free trial|trial period|proposal|statement of work|SOW|quote|engagement model|next steps|get started|book a (demo|call|meeting)|contact (us|sales)|schedule a (demo|call))\b/g;
const offerLines = (text: string) => {
  const found: string[] = [];
  for (const hit of text.matchAll(OFFER)) {
    const at = hit.index ?? 0;
    const line = text.slice(Math.max(0, text.lastIndexOf("\n", at - 1) + 1, at - 160), Math.min(text.length, at + 200)).replace(/\s+/g, " ").trim();
    if (!found.some((f) => f.includes(line.slice(0, 60)))) found.push(line);
    if (found.length >= 8) break;
  }
  return found;
};
/** The start, a stretch from the middle and the end: enough to tell what a long document is. */
const sample = (text: string) => (text.length <= 14_000 ? text : `${text.slice(0, 8000)}\n[…]\n${text.slice(Math.floor(text.length / 2) - 1500, Math.floor(text.length / 2) + 1500)}\n[…]\n${text.slice(-3000)}`);

const Filed = z.object({
  type: z.enum(SOURCE_TYPES),
  ours: z.enum(["ours", "third_party", "unclear"]),
  pitch: z.boolean(),
  pitchWhy: z.string(),
  topics: z.array(z.string()),
  summary: z.string(),
});

async function readThrough(name: string, text: string): Promise<Filing> {
  const at = new Date().toISOString();
  const offers = offerLines(text);
  if (hasLLM()) {
    try {
      const brand = getBrand();
      const out = await structured({
        schema: Filed,
        effort: "low",
        system:
          `You file documents for ${brand.name || "a company"}'s content team so they, and their assistant, can find the right one fast. Read the document and say what it is.\n` +
          "type: product (describes a product, service or technology and what it does), pitch (sales material whose main job is to sell: a pitch deck, proposal, offer or one-pager with a call to action), case_study (a customer story or result), pricing (prices, plans, rate cards), company (about the company itself, its positioning or wording), competitor (about a rival), process (how the team works: playbooks, checklists, internal how-tos), reference (background knowledge that is good to know but sells nothing), other.\n" +
          "ours: \"ours\" when it is about something this company itself sells, delivers or services; \"third_party\" when it is about another vendor's product or general technology with nothing saying this company offers it; \"unclear\" otherwise.\n" +
          "pitch: true only when the document itself makes an offer to a buyer, such as a POC or proof of concept, a pilot, a trial, a proposal, a quote, or a clear next step to buy. A document that only describes a product is product with pitch false. A product document that also offers a POC is product with pitch true. In pitchWhy, quote the few words that show the offer, or leave it empty.\n" +
          "topics: up to 8 products, services, technologies, vendors or customer names the document is really about, as short names. summary: one or two plain sentences on what it covers and when to use it.\n" +
          "Judge only from the text. Lines that mention an offer anywhere in the document are listed separately; check them against the text before trusting them.",
        user: `Document: ${name}\n\n${offers.length ? `Lines that may show an offer:\n- ${offers.join("\n- ")}\n\n` : ""}Text:\n${sample(text)}`,
      });
      return { type: out.type, ours: out.ours, pitch: out.pitch, pitchWhy: out.pitch ? out.pitchWhy.trim().slice(0, 160) || undefined : undefined, topics: [...new Set(out.topics.map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 8), summary: out.summary.trim().slice(0, 320), by: "model", at };
    } catch {
      // fall through to the rules
    }
  }
  // Without a model: the document's own words decide, roughly.
  const t = `${name}\n${text.slice(0, 20_000)}`.toLowerCase();
  const type: SourceType = /case study|customer story|success story/.test(t) ? "case_study" : /\b(pricing|price list|rate card|per (seat|user|month))\b/.test(t) ? "pricing" : /\b(playbook|checklist|runbook|how we|internal)\b/.test(t) ? "process" : /\b(competitor|versus|vs\.|battle ?card)\b/.test(t) ? "competitor" : /\b(about us|our mission|who we are)\b/.test(t) ? "company" : /\b(product|solution|service|feature|platform|datasheet)\b/.test(t) ? "product" : "other";
  return { type, ours: "unclear", pitch: offers.length > 0, pitchWhy: offers[0]?.slice(0, 160), topics: [], summary: text.trim().split("\n").find((l) => l.trim().length > 20)?.trim().slice(0, 200) ?? "", by: "rules", at };
}

// Three documents at a time, so sixty dropped files do not become sixty model calls at once.
const filingLines: Promise<unknown>[] = [Promise.resolve(), Promise.resolve(), Promise.resolve()];
let filingTurn = 0;
const waiting = new Set<string>();
/** Files these sources (the parts of one document share a filing) from the given text, in the background. */
function fileLater(ids: string[], text: string) {
  if (PUBLIC_DEMO || ids.every((id) => waiting.has(id))) return;
  ids.forEach((id) => waiting.add(id));
  const name = index().find((s) => s.id === ids[0])?.name.replace(/ \(part \d+ of \d+\)$/, "") ?? "";
  const lane = filingTurn++ % filingLines.length;
  filingLines[lane] = filingLines[lane].then(async () => {
    try {
      const filed = await readThrough(name, text);
      store.write("knowledge", index().map((s) => (ids.includes(s.id) && s.filed?.by !== "person" ? { ...s, filed } : s)));
    } catch {} finally { ids.forEach((id) => waiting.delete(id)); }
  });
}
/** Sources added before filing existed, or interrupted by a restart, are picked up here. Returns how many are still to do. */
export function fileMissing() {
  const todo = index().filter((s) => !s.filed && !s.error && s.chars > 0);
  for (const s of todo.slice(0, 40)) if (!waiting.has(s.id)) fileLater([s.id], textOf(s.id));
  return todo.length;
}
/** File a source again by reading it, or set how it is filed by hand. */
export async function refile(id: string, by: { type?: string; pitch?: boolean; ours?: string } = {}) {
  const source = index().find((s) => s.id === id);
  if (!source) throw new Error("That source is no longer here.");
  const hand = by.type !== undefined || by.pitch !== undefined || by.ours !== undefined;
  const before = hand ? source.filed ?? (await readThrough(source.name, textOf(id))) : undefined;
  const filed: Filing = before
    ? { ...before, type: SOURCE_TYPES.includes(by.type as SourceType) ? (by.type as SourceType) : before.type, pitch: by.pitch ?? before.pitch, ours: by.ours === "ours" || by.ours === "third_party" || by.ours === "unclear" ? by.ours : before.ours, by: "person", at: new Date().toISOString() }
    : await readThrough(source.name, textOf(id));
  store.write("knowledge", index().map((s) => (s.id === id ? { ...s, filed } : s)));
  return { ...source, filed };
}

const linkName = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").slice(0, 90);

/** One address: a page is kept as its text, a file (PDF, Word, PowerPoint, Excel) is read as a document. */
async function readLink(url: string, addedBy?: string, id?: string, via?: string, following = false): Promise<{ saved: Source[]; links: string[]; anchors: Anchor[] }> {
  const page = await fetchPage(url, MAX_CHARS, 1_500_000);
  if (page.file) {
    const text = await documentText(page.file.name, page.file.bytes);
    const one = put({ kind: "link", name: page.file.name.slice(0, 90), url, addedBy, via, truncated: text.length > MAX_CHARS || undefined }, text, id);
    return { saved: [one], links: [], anchors: [] };
  }
  // A page with almost nothing on it (a menu, a frame holder) is not worth keeping, but its links are.
  if (page.text.length < 40) {
    if (!following) throw new Error("That page has almost no readable text. Pages that only load in the browser can't be read; a Google Doc or a plain page works best.");
    return { saved: [], links: page.links, anchors: page.anchors };
  }
  return { saved: [put({ kind: "link", name: (via && page.title) || linkName(url), url, addedBy, via, truncated: page.truncated || undefined }, page.text, id)], links: page.links, anchors: page.anchors };
}

export async function addLink(raw: string, addedBy?: string, id?: string) {
  const url = httpUrl(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  if (!url) throw new Error(`"${raw.trim().slice(0, 80)}" is not a web address.`);
  // The same link again: the source that is already there is read again, not added twice.
  const twin = id ? undefined : index().find((s) => s.url && sameLink(s.url) === sameLink(url));
  id ??= twin?.id;
  try {
    const saved = (await readLink(url, addedBy, id)).saved[0];
    return twin ? { ...saved, already: true } : saved;
  } catch (error) {
    // Kept in the list with the reason, so it can be fixed and read again.
    return put({ kind: "link", name: linkName(url), url, addedBy, error: error instanceof Error ? error.message : String(error) }, "", id);
  }
}

// ---------- A link together with what it links to ----------
// The page is read, then the pages and files it links to on the same site, then theirs: nearest
// first, up to a set number, in the background. Each becomes a source of its own and is filed.

export const MAX_FOLLOW = 100;
export type Crawl = { url: string; running: boolean; read: number; added: number; failed: number; left: number; at: string; note?: string; /** What the person asked to be read or left out, in their words. */ guide?: string; /** Menu and footer links, and ones the instructions ruled out, that were not followed. */ skipped?: number; /** Held by a person: nothing more is read until they continue. */ paused?: boolean; /** Ended by a person before it was through. */ stopped?: boolean; /** The sources this run added that were not there before, so they can be taken out again. */ ids?: string[]; /** How many were taken out again. */ removed?: number };
export const crawlStatus = () => store.read<Crawl | null>("knowledge-crawl", null);
// What a person asked of the run in progress, by workspace. The run looks here between pages.
const crawlAsk = new Map<string, { paused?: boolean; stop?: boolean; undo?: boolean }>();

/** Pause, continue, stop, or undo (stop and take out what it added) the link being followed. Undo also works after it has finished. */
export function steerCrawl(action: string) {
  const now = crawlStatus();
  if (!now) throw new Error("No link is being followed.");
  const ws = currentWorkspace();
  const live = now.running && crawlAsk.has(ws);
  const ask = crawlAsk.get(ws) ?? {};
  if (action === "pause" || action === "resume") {
    if (!live) throw new Error("That run has already ended.");
    ask.paused = action === "pause";
    store.write("knowledge-crawl", { ...now, paused: ask.paused, at: new Date().toISOString() });
  } else if (action === "stop") {
    if (live) { ask.stop = true; ask.paused = false; }
    store.write("knowledge-crawl", { ...now, running: false, paused: false, stopped: true, left: 0, at: new Date().toISOString() });
  } else if (action === "undo") {
    if (crawlAsk.has(ws)) { ask.stop = true; ask.undo = true; ask.paused = false; }
    const ids = now.ids ?? [];
    const had = new Set(index().map((s) => s.id));
    const gone = ids.filter((id) => had.has(id));
    store.write("knowledge", index().filter((s) => !ids.includes(s.id)));
    for (const id of gone) store.remove(`knowledge-${id}`);
    store.write("knowledge-crawl", { ...now, running: false, paused: false, stopped: now.running || now.stopped, left: 0, ids: [], removed: (now.removed ?? 0) + gone.length, at: new Date().toISOString() });
  } else throw new Error("Use pause, resume, stop or undo.");
  return crawlStatus();
}

const Picked = z.object({ follow: z.array(z.number().int()) });
/**
 * Which of a page's links to read next. With no instructions: the links in the page's own content, never the menu
 * across the top or the footer. With instructions: the connected model reads them against every link on the page
 * (menu and footer included, since the person may have asked for those) and picks.
 */
async function choose(anchors: Anchor[], guide: string, start: string): Promise<{ follow: string[]; byModel: boolean }> {
  const plain = anchors.filter((a) => a.area === "body").map((a) => a.url);
  if (!guide || !hasLLM() || !anchors.length) return { follow: plain, byModel: false };
  const list = anchors.slice(0, 250);
  try {
    const out = await structured({
      schema: Picked, effort: "low", maxTokens: 1200,
      system:
        "You decide which links on a web page a company's knowledge base should read next. The person gave instructions; follow them exactly.\n" +
        "Each link is listed with a number, where it sits (body = the page's own content, menu = the navigation across the top or side, footer = the bottom of the site), its words and its address.\n" +
        "Rules: 1. What the instructions ask to be left out is left out, wherever it sits. 2. What they ask for is followed, wherever it sits, menu and footer included. " +
        "3. For anything the instructions do not speak to: follow body links that plainly carry real content about the company, its products, customers or pricing, and leave out menu and footer links, and pages such as about, careers, support, contact, legal, privacy, terms, login and sign-up.\n" +
        "Answer with the numbers to follow. An empty list is a fine answer.",
      user: `Starting page: ${start}\nInstructions: ${guide}\n\nLinks:\n${list.map((a, i) => `${i + 1}. [${a.area}] ${a.text || "(no words)"} — ${a.url}`).join("\n")}`,
    });
    return { follow: [...new Set(out.follow)].map((n) => list[n - 1]?.url).filter((u): u is string => Boolean(u)), byModel: true };
  } catch {
    return { follow: plain, byModel: false };
  }
}

export function addSite(raw: string, addedBy?: string, guide = "") {
  guide = guide.replace(/\s+/g, " ").trim().slice(0, 600);
  if (PUBLIC_DEMO) throw new Error("Sources are not kept in the public demo.");
  const start = httpUrl(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  if (!start) throw new Error(`"${raw.trim().slice(0, 80)}" is not a web address.`);
  const now = crawlStatus();
  if (now?.running && Date.now() - Date.parse(now.at) < 5 * 60_000) throw new Error("Another link is still being followed. Wait for it to finish.");
  const state: Crawl = { url: start, running: true, read: 0, added: 0, failed: 0, left: 1, at: new Date().toISOString(), ids: [], guide: guide || undefined, skipped: 0 };
  if (guide && !hasLLM()) state.note = "No model is connected, so your instructions could not be applied. Only links in each page's own content are followed.";
  const ask: { paused?: boolean; stop?: boolean; undo?: boolean } = {};
  const ws = currentWorkspace();
  crawlAsk.set(ws, ask);
  const save = () => store.write("knowledge-crawl", { ...state, paused: ask.paused || undefined, at: new Date().toISOString() });
  save();
  const strip = sameLink;
  const seen = new Set([strip(start)]);
  // Links that were looked at and left alone.
  const passed = new Map<string, string>();
  // Two levels down from the page that was added: its links, and theirs.
  let queue: { url: string; depth: number }[] = [{ url: start, depth: 0 }];
  const existing = () => new Map(index().filter((s) => s.url).map((s) => [strip(s.url!), s.id]));
  (async () => {
    try {
      while (queue.length && state.read < MAX_FOLLOW + 1) {
        // One at a time with a breath in between: reading a PDF is heavy, and the app has to stay quick for everyone meanwhile.
        await new Promise((r) => setTimeout(r, 200));
        // Paused: wait here, and say so every little while so the run is not taken for a dead one.
        for (let waited = 0; ask.paused && !ask.stop; waited++) { if (waited % 30 === 0) save(); await new Promise((r) => setTimeout(r, 1000)); }
        if (ask.stop) break;
        const batch = queue.splice(0, 1);
        await Promise.all(batch.map(async ({ url, depth }) => {
          try {
            const known = existing().get(strip(url));
            const out = await readLink(url, addedBy, known, url === start ? undefined : start, true);
            // Undone while this page was being read: it goes back out too.
            if (ask.undo) { if (!known) for (const s of out.saved) if (!(s as { already?: boolean }).already) removeSource(s.id); return; }
            // Stopped while this page was being read: it is kept, and counted on the record the person left.
            if (ask.stop) { const now = crawlStatus(); if (now) store.write("knowledge-crawl", { ...now, read: now.read + 1, added: now.added + out.saved.length, ids: [...(now.ids ?? []), ...(known ? [] : out.saved.filter((s) => !(s as { already?: boolean }).already).map((s) => s.id))] }); return; }
            // A page with the same words as a source that is already there adds nothing.
            const fresh = out.saved.filter((s) => !(s as { already?: boolean }).already);
            state.added += fresh.length;
            if (!known) state.ids!.push(...fresh.map((s) => s.id));
            // A page that only holds frames or a menu does not count as a level.
            if (depth < 2) {
              // Only links not met before are weighed, so a menu repeated on every page is judged once.
              const fresh = out.anchors.filter((a) => !seen.has(strip(a.url)) && (!passed.has(strip(a.url)) || (a.area === "body" && passed.get(strip(a.url)) !== "body")));
              const { follow } = await choose(fresh, guide, start);
              const yes = new Set(follow.map(strip));
              for (const a of fresh) {
                if (!yes.has(strip(a.url))) { passed.set(strip(a.url), a.area); state.skipped = passed.size; continue; }
                passed.delete(strip(a.url));
                if (seen.size <= MAX_FOLLOW) { seen.add(strip(a.url)); queue.push({ url: a.url, depth: out.saved.length ? depth + 1 : depth }); }
              }
            }
          } catch (error) {
            state.failed++;
            if (depth === 0) state.note = error instanceof Error ? error.message : String(error);
          }
          state.read++;
        }));
        // Nearest pages first.
        queue = queue.sort((a, b) => a.depth - b.depth);
        state.left = queue.length;
        if (!ask.stop) save();
      }
    } finally {
      if (crawlAsk.get(ws) === ask) crawlAsk.delete(ws);
      // Stopped or undone by a person: what they left on record stands.
      if (!ask.stop) { state.running = false; state.left = 0; save(); }
    }
  })();
  return state;
}

export function addText(name: string, text: string, addedBy?: string, kind: "file" | "note" = "file") {
  if (text.trim().length < 20) throw new Error(`${name || "That"} has almost no text in it.`);
  return put({ kind, name: (name || "Note").slice(0, 90), addedBy }, text);
}

/** A picture is read once by the connected model: the words on it and what it shows. */
/** The words of a source that was typed or uploaded, for editing. Links are read from their page, so they are edited there. */
const MAX_PARTS = 8;
/** A PDF, Word, PowerPoint or Excel file. A long one is kept as several parts so none of it is cut off early. */
export async function addDocument(name: string, bytes: Uint8Array, addedBy?: string) {
  const text = await documentText(name, bytes);
  // Parts end on a paragraph where one is near.
  const pieces: string[] = [];
  let rest = text;
  while (rest.length && pieces.length < MAX_PARTS) {
    if (rest.length <= MAX_CHARS) { pieces.push(rest); rest = ""; break; }
    const cut = rest.lastIndexOf("\n\n", MAX_CHARS);
    const at = cut > MAX_CHARS * 0.6 ? cut : MAX_CHARS;
    pieces.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  const label = name.trim().slice(0, 110) || "Document";
  // Saved last part first, so the list shows them in reading order.
  const saved = pieces.map((piece, i) => ({ piece, i })).reverse().map(({ piece, i }) => put({ kind: "file", name: pieces.length > 1 ? `${label} (part ${i + 1} of ${pieces.length})` : label, addedBy, truncated: (i === pieces.length - 1 && rest.length > 0) || undefined }, piece, undefined, true)).reverse();
  // The whole document is read through once and every part carries the same filing.
  fileLater(saved.map((s) => s.id), text);
  return saved;
}

export function sourceText(id: string) {
  const source = index().find((s) => s.id === id);
  if (!source) throw new Error("That source is no longer here.");
  if (source.kind === "link") throw new Error("A link is read from its page. Change the page, then press Read again.");
  return { id, name: source.name, kind: source.kind, text: textOf(id) };
}

/** Replaces the words of a note, an uploaded file or a picture's description. It keeps its place and its id. */
export function editSource(id: string, text: string, by?: string) {
  const source = index().find((s) => s.id === id);
  if (!source) throw new Error("That source is no longer here.");
  if (source.kind === "link") throw new Error("A link is read from its page. Change the page, then press Read again.");
  if (text.trim().length < 20) throw new Error("That is almost no text. Write a little more, or remove the source instead.");
  // A note is named after its first line, so the name follows the edit; files and pictures keep theirs.
  const name = source.kind === "note" ? text.trim().split("\n")[0].slice(0, 60) || "Note" : source.name;
  return put({ kind: source.kind, name: name.slice(0, 90), addedBy: source.addedBy ?? by }, text, id);
}

export async function addImage(name: string, image: { type: string; data: string }, addedBy?: string) {
  if (!hasLLM()) throw new Error("Pictures are read by the connected model. Connect one under Brain first.");
  // The very same picture again: the source it already made stands, and the model is not asked to read it twice.
  const pic = createHash("sha1").update(image.data).digest("hex");
  const twin = index().find((s) => s.pic === pic);
  if (twin) return { ...twin, already: true };
  const text = await runAgent({
    system: "You turn a company's picture (a slide, brochure, screenshot, chart or product shot) into reference notes for a sales assistant. Write out every word on it exactly, then describe in plain sentences what it shows and any facts or numbers it states. No preamble, no opinions.",
    tools: [],
    history: [{ role: "user", content: `Picture: ${name}`, images: [image] }],
    runTool: async () => "",
  });
  return put({ kind: "image", name: (name || "Picture").slice(0, 90), addedBy, pic }, text);
}

export const rereadSource = async (id: string, by?: string) => {
  const source = index().find((s) => s.id === id);
  if (!source?.url) throw new Error("Only a link can be read again.");
  return addLink(source.url, by, id);
};

export function removeSource(id: string) {
  store.write("knowledge", index().filter((s) => s.id !== id));
  store.remove(`knowledge-${id}`);
}

const TYPE_WORDS: Record<SourceType, string> = { product: "product or service", pitch: "sales pitch", case_study: "case study", pricing: "pricing", company: "about the company", competitor: "competitor", process: "internal process", reference: "background knowledge", other: "other" };
export const describeFiling = (f: Filing) => `${TYPE_WORDS[f.type]}${f.ours === "ours" ? ", ours" : f.ours === "third_party" ? ", third party (nothing says we sell it)" : ""}${f.pitch ? `, includes an offer${f.pitchWhy ? ` ("${f.pitchWhy}")` : ""}` : f.type === "product" ? ", no offer or pitch in it" : ""}`;

/** The catalogue of sources as filed, for Crest to pick from. */
export function sourceCatalogue(filter: { type?: string; pitch?: boolean; about?: string } = {}) {
  const about = (filter.about ?? "").toLowerCase().trim();
  return index().filter((s) => !s.error && s.chars > 0)
    .filter((s) => (!filter.type || s.filed?.type === filter.type) && (filter.pitch === undefined || Boolean(s.filed?.pitch) === filter.pitch) && (!about || `${s.name} ${s.filed?.topics.join(" ") ?? ""} ${s.filed?.summary ?? ""}`.toLowerCase().includes(about)))
    .map((s) => ({ id: s.id, name: s.name, kind: s.kind, characters: s.chars, filedAs: s.filed ? describeFiling(s.filed) : "not filed yet", type: s.filed?.type, pitch: s.filed?.pitch, ours: s.filed?.ours, topics: s.filed?.topics, summary: s.filed?.summary }));
}
/** One source in full (or as much as fits), by id or name. */
export function readSource(idOrName: string, maxChars = 14_000) {
  const key = idOrName.trim().toLowerCase();
  const source = index().find((s) => s.id === idOrName) ?? index().find((s) => s.name.toLowerCase() === key) ?? index().find((s) => s.name.toLowerCase().includes(key));
  if (!source) return null;
  const text = textOf(source.id);
  return { id: source.id, name: source.name, filedAs: source.filed ? describeFiling(source.filed) : undefined, text: text.slice(0, maxChars), truncated: text.length > maxChars };
}

const Opened = z.object({ picks: z.array(z.number()) });
/**
 * What Crest needs in front of it to answer a prospect. The passages that share words with the
 * conversation are always included. With many sources that is not enough: a prospect rarely uses the
 * words a one-pager does. So Crest also looks down the catalogue of how every source is filed,
 * picks the few that should hold the answer, and those are put in front of it in full.
 */
/**
 * Everything the company itself offers, one line each, from how the sources are filed. It goes into every reply,
 * so Crest knows the whole range even when the prospect describes a need in words no source uses.
 */
export function offerings(maxChars = 7000): string {
  const mine = index().filter((s) => !s.error && s.chars > 0 && s.filed && s.filed.ours !== "third_party" && (s.filed.type === "product" || s.filed.type === "pitch" || s.filed.type === "pricing" || s.filed.type === "case_study"));
  const order = ["product", "pitch", "case_study", "pricing"];
  // Sources about the same thing (a one-pager, its case study, the same page in three languages) share their first topic,
  // so they become one line and the list has room for the whole range.
  const groups = new Map<string, Source[]>();
  for (const s of mine) {
    const key = (s.filed!.topics[0] || s.name).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const lines = [...groups.values()]
    .map((list) => list.sort((x, y) => order.indexOf(x.filed!.type) - order.indexOf(y.filed!.type)))
    .sort((x, y) => order.indexOf(x[0].filed!.type) - order.indexOf(y[0].filed!.type) || y.length - x.length)
    .map((list) => {
      const lead = list[0].filed!;
      const kinds = [...new Set(list.map((s) => s.filed!.type.replace("_", " ")))].join(", ");
      const topics = [...new Set(list.flatMap((s) => s.filed!.topics))].slice(0, 8).join(", ");
      return `- ${lead.topics[0] || list[0].name} (${kinds}${list.some((s) => s.filed!.pitch) ? ", has an offer" : ""}${list.length > 1 ? `, ${list.length} sources` : ""}): ${lead.summary.slice(0, 220)}${topics ? ` [${topics}]` : ""}`;
    });
  let out = "";
  for (const line of lines) { if (out.length + line.length > maxChars) break; out += `${line}\n`; }
  return out.trim();
}

/** A second look when a draft says the company does not offer something: the sources that fit the need, opened in full, leaving out the ones already read. */
export async function secondLook(need: string, already: string[], maxChars = 9000): Promise<{ text: string; read: string[] }> {
  try {
    const found = await findSources(`A prospect wrote this. Which of our own products, services or offers could meet the need they describe, even if they use different words for it?\n${need.slice(0, 900)}`);
    const picked = found.matches.map((m) => index().find((s) => s.id === m.id)).filter((s): s is Source => Boolean(s) && !already.includes(s!.name)).slice(0, 4);
    if (!picked.length) return { text: "", read: [] };
    const room = Math.max(1500, Math.floor(maxChars / picked.length) - 120);
    return { text: picked.map((s) => `[${s.name}${s.filed ? ` | filed as ${describeFiling(s.filed)}` : ""}]\n${textOf(s.id).slice(0, room)}`).join("\n\n"), read: picked.map((s) => s.name) };
  } catch {
    return { text: "", read: [] };
  }
}

export async function knowledgeForReply(conversation: string, maxChars = 18_000): Promise<{ text: string; sources: number; read: string[] }> {
  const found = knowledgeFor(conversation, 6000);
  const range = offerings();
  const base = { ...found, text: range ? `${found.text}\n\nEverything the company offers (one line per source; a full source can only be quoted when it is opened below):\n${range}` : found.text };
  const all = index().filter((s) => !s.error && s.chars > 0);
  if (all.length <= MAX_OPEN || !hasLLM()) return { ...base, read: [] };
  try {
    const lines = all.map((s, n) => `${n}. ${s.name}${s.filed ? ` | ${s.filed.type}${s.filed.pitch ? ", has an offer" : ""}${s.filed.ours === "third_party" ? ", third party" : ", ours"} | ${s.filed.topics.slice(0, 8).join(", ")} | ${s.filed.summary.slice(0, 220)}` : ""}`.slice(0, 380));
    const out = await structured({
      schema: Opened,
      effort: "medium",
      system:
        "A salesperson is about to answer a prospect. Below is the conversation and a numbered catalogue of the company's reference sources. Pick the sources that most likely hold the facts needed to answer the prospect's latest message well: the product or service they are asking about, its pricing, a pitch or offer for it, a matching case study. " +
        "Prospects describe a need in their own words and rarely know a product's name, so match on what each product does, not on shared words: read every line, and ask of each of the company's own products whether it solves the problem described. Their industry matters too (a healthcare buyer points to anything filed for healthcare). When two sources cover the same product, pick both. " +
        "Return up to 6 numbers, the company's own products and offers first. Return none only when the message needs no facts (a greeting, scheduling, a thank-you).",
      user: `Conversation (latest last):\n${conversation.slice(-3000)}\n\nCatalogue:\n${lines.join("\n")}`,
      maxTokens: 400,
    });
    const picked = [...new Set(out.picks.filter((n) => Number.isInteger(n) && all[n]))].slice(0, 6).map((n) => all[n]);
    if (!picked.length) return { ...base, read: [] };
    const room = Math.max(1800, Math.floor((maxChars - base.text.length) / picked.length) - 120);
    const opened = picked.map((s) => `[${s.name}${s.filed ? ` | filed as ${describeFiling(s.filed)}` : ""}]\n${textOf(s.id).slice(0, room)}`).join("\n\n");
    return { text: `${base.text}\n\nSources opened in full because they should hold the answer:\n\n${opened}`.slice(0, maxChars + 2000), sources: base.sources, read: picked.map((s) => s.name) };
  } catch {
    return { ...base, read: [] };
  }
}

const Found = z.object({ matches: z.array(z.object({ n: z.number(), why: z.string() })), note: z.string() });
/**
 * Crest finds the sources that fit what the person describes: a need, a situation, a question,
 * not just a word. It picks from the catalogue of how each source is filed.
 */
export async function findSources(question: string) {
  const asked = question.trim().slice(0, 1200);
  if (asked.length < 3) throw new Error("Say what you are looking for.");
  if (!hasLLM()) throw new Error("Connect a model under Brain for Crest to search. The search box still finds names, topics and summaries.");
  const all = index().filter((s) => !s.error && s.chars > 0);
  if (!all.length) return { matches: [], note: "There are no sources yet." };
  const lines = all.map((s, n) => `${n}. ${s.name}${s.filed ? ` | ${describeFiling(s.filed)} | ${s.filed.topics.join(", ")} | ${s.filed.summary}` : ` | ${textOf(s.id).slice(0, 160).replace(/\s+/g, " ")}`}`.slice(0, 420));
  const out = await structured({
    schema: Found,
    effort: "low",
    system:
      "A sales team keeps reference sources (product one-pagers, pitches, case studies, pricing, background). Someone describes what they need. From the numbered catalogue, pick the sources that would really help, best first, at most 15. " +
      "Think about what the need implies: a customer problem points to the products that solve it, a product name points to its one-pager and any pitch or case study for it, an abbreviation points to what it stands for. " +
      "For each pick give its number and, in under 15 words, why it fits. Pick nothing that does not fit; an empty list is fine. In note, one sentence on what you found or what is missing.",
    user: `Looking for: ${asked}\n\nCatalogue:\n${lines.join("\n")}`,
    maxTokens: 2000,
  });
  const seen = new Set<number>();
  return { matches: out.matches.filter((m) => Number.isInteger(m.n) && all[m.n] && !seen.has(m.n) && seen.add(m.n)).slice(0, 15).map((m) => ({ id: all[m.n].id, why: m.why.trim().slice(0, 160) })), note: out.note.trim().slice(0, 300) };
}

const STOP = new Set("the and for with that this from have your you are was were will would could should about what when where which their there they them then than into over also just more most some such only very been being does did not but can our out who how why its it's a an of to in on at is it as be or by we us i me my".split(" "));
const MAX_OPEN = 14;
/** The 80 words a text uses most. */
function keyTerms(text: string) {
  const count = new Map<string, number>();
  for (const w of words(text)) count.set(w, (count.get(w) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, 80).map(([w]) => w);
}
function words(text: string) { return wordsOf(text); }
const wordsOf = (text: string) => (text.toLowerCase().match(/[a-z0-9][a-z0-9'+-]{2,}/g) ?? []).filter((w) => !STOP.has(w));

/**
 * The parts of the company's sources that bear on a question, for a prompt.
 * Passages are picked by the words they share with the question; with little
 * to go on, the start of each source is used so the basics are always there.
 */
export function knowledgeFor(question: string, maxChars = 9000) {
  const basics = brandBrief();
  const everything = index().filter((s) => !s.error && s.chars > 0);
  if (!everything.length) return { text: basics, sources: 0 };
  const asked = new Set(words(question));
  // With many sources, opening every one for every question is slow. So the likeliest few are picked
  // first from what is already known about each (its name, how it is filed, the words it uses most),
  // and only those are opened and searched passage by passage.
  let sources = everything;
  if (everything.length > MAX_OPEN) {
    const lacking = everything.filter((s) => !s.terms);
    if (lacking.length) {
      const made = new Map(lacking.map((s) => [s.id, keyTerms(textOf(s.id))]));
      store.write("knowledge", index().map((s) => (made.has(s.id) ? { ...s, terms: made.get(s.id) } : s)));
      for (const s of lacking) s.terms = made.get(s.id);
    }
    sources = everything
      .map((s, n) => { const known = new Set([...(s.terms ?? []), ...words(`${s.name} ${s.filed?.topics.join(" ") ?? ""} ${s.filed?.summary ?? ""}`)]); let hit = 0; for (const w of asked) if (known.has(w)) hit++; return { s, n, hit: hit + (hit && s.filed?.ours === "ours" ? 0.5 : 0) }; })
      .sort((a, b) => b.hit - a.hit || a.n - b.n).slice(0, MAX_OPEN).map((x) => x.s);
  }
  // A source filed under what is being asked about counts for more, and its label says what it is.
  const boost = (s: Source) => (s.filed ? words(`${s.filed.topics.join(" ")} ${s.filed.type.replace("_", " ")} ${s.filed.pitch ? "pitch poc pilot offer" : ""}`).some((w) => asked.has(w)) ? 0.15 : 0 : 0);
  const label = new Map(sources.map((s) => [s.name, `${s.name}${s.filed ? ` | filed as ${describeFiling(s.filed)}` : ""}`]));
  const passages = sources.flatMap((s) =>
    textOf(s.id).split(/\n{2,}/).reduce<string[]>((acc, para) => {
      // Join short lines into passages of a few hundred characters.
      if (acc.length && acc[acc.length - 1].length < 500) acc[acc.length - 1] += `\n${para}`;
      else acc.push(para);
      return acc;
    }, []).map((text, n) => { const hits = words(text).reduce((sum, w) => sum + (asked.has(w) ? 1 : 0), 0) / Math.sqrt(40 + text.length / 6); return { source: s.name, text, n, score: hits ? hits + boost(s) : 0 }; }),
  );
  const ranked = [...passages].sort((a, b) => b.score - a.score || a.n - b.n);
  const picked: typeof passages = [];
  let used = basics.length;
  for (const p of ranked) {
    if (used + p.text.length > maxChars) continue;
    if (p.score === 0 && p.n > 0 && picked.length >= sources.length) continue;
    picked.push(p);
    used += p.text.length + p.source.length + 8;
  }
  const bySource = new Map<string, string[]>();
  for (const p of picked.sort((a, b) => a.source.localeCompare(b.source) || a.n - b.n)) bySource.set(p.source, [...(bySource.get(p.source) ?? []), p.text]);
  const body = [...bySource].map(([name, parts]) => `[${label.get(name) ?? name}]\n${parts.join("\n…\n")}`).join("\n\n");
  return { text: [basics, body].filter(Boolean).join("\n\n"), sources: everything.length };
}
