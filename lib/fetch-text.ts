import { assertPublicUrl, STRICT_URLS } from "./safe-fetch";

// Reads a page someone linked (a Google Doc or Sheet, a Notion page, any
// public web page) as plain text. The page must be readable without signing in.

const MAX_BYTES = 400_000;
const MAX_CHARS = 12_000;


/** Google Docs and Sheets have a plain-text export; other pages are read as they are. */
function readableUrl(raw: string) {
  const doc = raw.match(/^https:\/\/docs\.google\.com\/document\/d\/([\w-]+)/);
  if (doc) return `https://docs.google.com/document/d/${doc[1]}/export?format=txt`;
  const sheet = raw.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)/);
  if (sheet) return `https://docs.google.com/spreadsheets/d/${sheet[1]}/export?format=csv`;
  return raw;
}

const PRIVATE = "That page can't be read without signing in. Share it so anyone with the link can view it, then try again.";

// Follows redirects by hand so every hop is checked against the URL guard.
async function get(url: string): Promise<Response> {
  let next = url;
  for (let hop = 0; hop < 6; hop++) {
    if (STRICT_URLS) await assertPublicUrl(next);
    const res = await fetch(next, { redirect: "manual", headers: { Accept: "text/plain, text/csv, text/html;q=0.9, */*;q=0.5", "User-Agent": "Mozilla/5.0 (compatible; RippleReader/1.0)" }, signal: AbortSignal.timeout(15_000) });
    if (res.status < 300 || res.status >= 400) return res;
    const location = res.headers.get("location");
    if (!location) return res;
    next = new URL(location, next).toString();
    if (/accounts\.google\.com|\/login|\/signin|\/sign-in/i.test(next)) throw new Error(PRIVATE);
  }
  throw new Error("That link redirects too many times.");
}

function htmlToText(html: string) {
  return html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|br)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"');
}

/** Reads a public page, Google Doc or Sheet as plain text. Also used for Crest's company sources. */
export async function fetchText(url: string, maxChars = MAX_CHARS, maxBytes = MAX_BYTES) {
  const res = await get(readableUrl(url));
  if (res.status === 401 || res.status === 403) throw new Error(PRIVATE);
  if (!res.ok) throw new Error(`That page answered with an error (${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer()).slice(0, maxBytes);
  const raw = new TextDecoder().decode(bytes);
  const isHtml = /html/i.test(res.headers.get("content-type") ?? "") || /^\s*<(!doctype|html)/i.test(raw);
  const text = (isHtml ? htmlToText(raw) : raw).replace(/^﻿/, "").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
  if (text.length < 40) throw new Error("That page has almost no readable text. Pages that only load in the browser can't be read; a Google Doc or a plain page works best.");
  return { text: text.slice(0, maxChars), truncated: text.length > maxChars };
}

/** Where on a page a link sits: in what the page is about, or in the furniture around it (the menu across the top, the footer). */
export type Area = "body" | "menu" | "footer";
export type Anchor = { url: string; text: string; area: Area };
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const FURNITURE = /(^|[\s_-])(footer|navbar|nav|menu|topbar|masthead|breadcrumbs?|sidebar|cookie[\w-]*)([\s_-]|$)/i;
/**
 * Walks the page's tags once and says, for every link, whether it is part of the page itself or of the menu or footer.
 * Also gives the page back without the menu and footer, so their words are not kept as if they were content.
 */
export function layout(raw: string): { links: { href: string; text: string; area: Area }[]; body: string } {
  const html = raw.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, " ");
  const stack: { tag: string; area?: Area }[] = [];
  const links: { href: string; text: string; area: Area }[] = [];
  const cuts: [number, number][] = [];
  let cutFrom = -1, cutDepth = -1;
  let open: { href: string; area: Area; from: number } | null = null;
  const areaNow = (): Area => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].area) return stack[i].area!; return "body"; };
  const attr = (attrs: string, name: string) => { const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs); return m ? (m[2] ?? m[3] ?? m[4] ?? "") : ""; };
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
    const tag = m[2].toLowerCase(), attrs = m[3], at = m.index!;
    if (m[1]) {
      if (tag === "a" && open) { links.push({ href: open.href, area: open.area, text: html.slice(open.from, at).replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 90) }); open = null; }
      const i = stack.map((e) => e.tag).lastIndexOf(tag);
      if (i < 0) continue;
      stack.length = i;
      if (cutFrom >= 0 && i <= cutDepth) { cuts.push([cutFrom, at + m[0].length]); cutFrom = -1; }
      continue;
    }
    const inContent = stack.some((e) => e.tag === "main" || e.tag === "article");
    const role = attr(attrs, "role").toLowerCase();
    const named = `${attr(attrs, "class")} ${attr(attrs, "id")}`;
    let area: Area | undefined;
    if (tag === "footer" || role === "contentinfo" || /(^|[\s_-])footer([\s_-]|$)/i.test(named)) area = "footer";
    // A <header> inside the article is the article's own heading, not the site's menu.
    else if (tag === "nav" || role === "navigation" || role === "banner" || (tag === "header" && !inContent) || (!inContent && ["div", "ul", "aside", "section"].includes(tag) && FURNITURE.test(named))) area = "menu";
    else if (tag === "main" || tag === "article" || role === "main") area = "body";
    const inside = areaNow();
    if (tag === "a" || tag === "area" || tag === "frame" || tag === "iframe") {
      const href = (attr(attrs, tag === "frame" || tag === "iframe" ? "src" : "href") || "").trim().replace(/&amp;/g, "&");
      if (href) { if (tag === "a" && !/\/\s*$/.test(attrs)) open = { href, area: area ?? inside, from: at + m[0].length }; else links.push({ href, area: area ?? inside, text: "" }); }
    }
    if (VOID.has(tag) || /\/\s*$/.test(attrs)) continue;
    if (area && area !== "body" && inside === "body" && cutFrom < 0) { cutFrom = at; cutDepth = stack.length; }
    stack.push({ tag, area });
  }
  if (cutFrom >= 0) cuts.push([cutFrom, html.length]);
  let body = "", last = 0;
  for (const [from, to] of cuts) { body += html.slice(last, from) + " "; last = to; }
  return { links, body: body + html.slice(last) };
}

export type Page = { url: string; title: string; text: string; truncated: boolean; /** Links in the page's own content, same site only. */ links: string[]; /** What the page says about itself for previews (its description), which is where a video page keeps the caption. */ about?: string; /** Every same-site link with its words and where it sits, the menu and footer ones included. */ anchors: Anchor[]; /** Set when the address is a file (PDF, Word, PowerPoint, Excel) and not a page. */ file?: { name: string; bytes: Uint8Array } };
const DOC = /\.(pdf|docx|pptx|xlsx)$/i;
const DOC_TYPE = /application\/(pdf|vnd\.openxmlformats|vnd\.ms-|msword)/i;
const SKIP = /\.(png|jpe?g|gif|webp|svg|ico|css|js|mjs|json|xml|zip|gz|mp4|mov|mp3|wav|woff2?|ttf|exe|dmg)$/i;

/** One address read as a page with its links, or as a file. Used for Crest's sources, including following a page's links. */
export async function fetchPage(url: string, maxChars = MAX_CHARS, maxBytes = 1_500_000): Promise<Page> {
  const res = await get(readableUrl(url));
  if (res.status === 401 || res.status === 403) throw new Error(PRIVATE);
  if (!res.ok) throw new Error(`That page answered with an error (${res.status}).`);
  const at = new URL(res.url || url);
  const kind = res.headers.get("content-type") ?? "";
  if (DOC_TYPE.test(kind) || DOC.test(at.pathname)) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > 20_000_000) throw new Error("That file is over 20 MB.");
    const named = decodeURIComponent(at.pathname.split("/").pop() || "file");
    return { url, title: named, text: "", truncated: false, links: [], anchors: [], file: { name: DOC.test(named) ? named : `${named}.${/pdf/i.test(kind) ? "pdf" : /word/i.test(kind) ? "docx" : /presentation/i.test(kind) ? "pptx" : "xlsx"}`, bytes } };
  }
  const raw = new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()).slice(0, maxBytes));
  const isHtml = /html/i.test(kind) || /^\s*<(!doctype|html)/i.test(raw);
  const laid = isHtml ? layout(raw) : null;
  const tidy = (t: string) => t.replace(/^\ufeff/, "").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
  // The page's own words. The menu and footer are left out unless that would leave next to nothing.
  const whole = tidy(isHtml ? htmlToText(raw) : raw);
  const own = laid ? tidy(htmlToText(laid.body)) : whole;
  const text = own.length >= Math.min(200, whole.length * 0.2) ? own : whole;
  const title = isHtml ? htmlToText(raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim().slice(0, 90) : "";
  const meta = (name: string) => { const tag = raw.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*>`, "i"))?.[0] ?? ""; return htmlToText(tag.match(/content=["']([^"']*)["']/i)?.[1] ?? "").replace(/\s+/g, " ").trim(); };
  const about = isHtml ? [meta("og:title"), meta("og:description") || meta("description")].filter(Boolean).join(" — ").slice(0, 1500) : "";
  // Where the page points: its links and, for pages built from frames, what the frames show. Same site only.
  const anchors: Anchor[] = [];
  for (const l of laid?.links ?? []) {
    if (/^(#|mailto:|tel:|javascript:|data:)/i.test(l.href)) continue;
    let to: URL;
    try { to = new URL(l.href, at); } catch { continue; }
    to.hash = "";
    if (!/^https?:$/.test(to.protocol) || to.hostname.replace(/^www\./, "") !== at.hostname.replace(/^www\./, "") || SKIP.test(to.pathname)) continue;
    const link = to.toString();
    const twin = anchors.find((x) => x.url === link);
    // The same address in the menu and in the page counts as the page's own.
    if (twin) { if (l.area === "body") twin.area = "body"; if (!twin.text) twin.text = l.text; continue; }
    anchors.push({ url: link, text: l.text, area: l.area });
  }
  const links = anchors.filter((x) => x.area === "body").map((x) => x.url);
  return { url, title, text: text.slice(0, maxChars), truncated: text.length > maxChars, links, anchors, ...(about ? { about } : {}) };
}
