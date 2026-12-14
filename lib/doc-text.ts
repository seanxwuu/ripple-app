import { strFromU8, unzipSync, zlibSync } from "fflate";
import { hasLLM, runAgent } from "./llm";

// Reads the words out of the documents people actually have: PDF, Word, PowerPoint and Excel.
// Word, PowerPoint and Excel files are zip archives of XML, so only the parts that hold text are opened.

const MAX_PART = 40_000_000; // bytes of one unpacked part
const entities = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
const strip = (xml: string) => entities(xml.replace(/<[^>]+>/g, ""));
const numbered = (name: string) => Number(name.match(/(\d+)\.xml$/)?.[1] ?? 0);

function parts(bytes: Uint8Array, wanted: RegExp) {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => wanted.test(f.name) && f.originalSize < MAX_PART });
  } catch {
    throw new Error("the file could not be opened. It may be damaged or protected with a password.");
  }
  return Object.entries(files).map(([name, data]) => ({ name, xml: strFromU8(data) }));
}

function word(bytes: Uint8Array) {
  const found = parts(bytes, /^word\/(document|footnotes|endnotes)\.xml$/).sort((a, b) => (a.name.includes("document") ? -1 : 1) - (b.name.includes("document") ? -1 : 1));
  return found.map((p) => strip(p.xml.replace(/<w:tab\b[^>]*\/>/g, "\t").replace(/<w:br\b[^>]*\/>/g, "\n").replace(/<\/w:p>\s*<\/w:tc>\s*<\/w:tr>/g, "\n").replace(/<\/w:p>\s*<\/w:tc>/g, " | ").replace(/<\/w:p>/g, "\n"))).join("\n\n");
}

function slides(bytes: Uint8Array) {
  const found = parts(bytes, /^ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml$/);
  const text = (xml: string) => strip(xml.replace(/<a:br\b[^>]*\/>/g, "\n").replace(/<\/a:p>/g, "\n")).replace(/\n{2,}/g, "\n").trim();
  const notes = new Map(found.filter((p) => p.name.includes("notesSlide")).map((p) => [numbered(p.name), text(p.xml)]));
  return found.filter((p) => p.name.startsWith("ppt/slides/")).sort((a, b) => numbered(a.name) - numbered(b.name)).map((p) => {
    const n = numbered(p.name);
    // A notes page repeats the slide number on a line of its own; that line is dropped.
    const said = (notes.get(n) ?? "").split("\n").filter((l) => !/^\d+$/.test(l.trim())).join("\n").trim();
    return `Slide ${n}\n${text(p.xml)}${said ? `\nSpeaker notes: ${said}` : ""}`;
  }).join("\n\n");
}

function sheets(bytes: Uint8Array) {
  const found = parts(bytes, /^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/);
  const shared = [...(found.find((p) => p.name.endsWith("sharedStrings.xml"))?.xml ?? "").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => strip(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, "")));
  return found.filter((p) => p.name.includes("worksheets/")).sort((a, b) => numbered(a.name) - numbered(b.name)).map((p) => {
    const rows = [...p.xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].slice(0, 5000).map((row) =>
      [...row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((cell) => {
        const inner = cell[2] ?? "";
        const value = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? "";
        if (/\bt="s"/.test(cell[1])) return shared[Number(value)] ?? "";
        if (/\bt="inlineStr"/.test(cell[1])) return strip(inner);
        return entities(value);
      }).filter(Boolean).join(" | "));
    return `Sheet ${numbered(p.name)}\n${rows.filter(Boolean).join("\n")}`;
  }).join("\n\n");
}

const SCAN_PAGES = 15;
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
/** A scanned page as a small grey PNG (about 1600 pixels on its long side), which is all a model needs to read it. */
function pagePicture(img: { data: Uint8Array | Uint8ClampedArray; width: number; height: number }) {
  const per = Math.round(img.data.length / (img.width * img.height));
  const step = Math.max(1, Math.round(Math.max(img.width, img.height) / 1600));
  const w = Math.floor(img.width / step), h = Math.floor(img.height / step);
  const raw = new Uint8Array((w + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const at = (y * step * img.width + x * step) * per;
    raw[y * (w + 1) + 1 + x] = per >= 3 ? (img.data[at] * 77 + img.data[at + 1] * 150 + img.data[at + 2] * 29) >> 8 : img.data[at];
  }
  const chunk = (type: string, body: Uint8Array) => {
    const out = new Uint8Array(12 + body.length), view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    let c = 0xffffffff;
    for (let i = 4; i < 8 + body.length; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
    view.setUint32(8 + body.length, (c ^ 0xffffffff) >>> 0);
    return out;
  };
  const head = new Uint8Array(13), hv = new DataView(head.buffer);
  hv.setUint32(0, w); hv.setUint32(4, h); head[8] = 8; // 8 bits, grey
  return Buffer.concat([Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), chunk("IHDR", head), chunk("IDAT", zlibSync(raw)), chunk("IEND", new Uint8Array(0))]).toString("base64");
}

async function pdf(bytes: Uint8Array) {
  const { extractText, extractImages, getDocumentProxy } = await import("unpdf");
  let doc;
  try {
    doc = await getDocumentProxy(new Uint8Array(bytes));
  } catch {
    throw new Error("the PDF could not be opened. It may be damaged or protected with a password.");
  }
  let text: string[];
  try {
    text = (await extractText(doc, { mergePages: false })).text as string[];
    // No words at all: the pages are pictures (a scan). The connected model reads each page instead.
    if (text.join("").trim().length < 20 && hasLLM()) {
      const pages = Math.min(doc.numPages, SCAN_PAGES);
      text = [];
      for (let n = 1; n <= pages; n++) {
        const found = await extractImages(doc, n).catch(() => []);
        const biggest = found.sort((a, b) => b.width * b.height - a.width * a.height)[0];
        if (!biggest || biggest.width * biggest.height < 40_000) { text.push(""); continue; }
        text.push(await runAgent({
          system: "You copy out a scanned page for a sales assistant's reference notes. Write every word on the page exactly, in reading order, keeping tables as rows. Describe any chart or diagram in one plain sentence. No preamble, no opinions. If the page is blank, answer with nothing.",
          tools: [], runTool: async () => "",
          history: [{ role: "user", content: `Page ${n}`, images: [{ type: "image/png", data: pagePicture(biggest) }] }],
        }).catch(() => ""));
      }
      if (doc.numPages > pages && text.some((t) => t.trim())) text.push(`(Only the first ${pages} of ${doc.numPages} scanned pages were read.)`);
    }
  } finally {
    // The reader keeps every page and font it opened until told to let go, which adds up fast on a small server.
    await (doc as unknown as { loadingTask?: { destroy(): Promise<void> }; cleanup?: () => Promise<unknown> }).loadingTask?.destroy().catch(() => {});
  }
  return text.map((page, i) => (page.trim() ? (page.startsWith("(Only") ? page : `Page ${i + 1}\n${page.trim()}`) : "")).filter(Boolean).join("\n\n");
}

export const DOCUMENT_TYPES = ["pdf", "docx", "pptx", "xlsx"];

// OpenDocument files (LibreOffice, Google exports) and e-books are zips too.
function openDocument(bytes: Uint8Array) {
  return parts(bytes, /^content\.xml$/).map((p) => strip(p.xml.replace(/<text:tab\b[^>]*\/>/g, "\t").replace(/<text:line-break\b[^>]*\/>/g, "\n").replace(/(<\/text:p>)?\s*<\/table:table-cell>\s*(?=<\/table:table-row>)/g, "").replace(/(<\/text:p>)?\s*<\/table:table-cell>/g, " | ").replace(/<\/(text:p|text:h|table:table-row)>/g, "\n"))).join("\n\n");
}
const fromHtml = (html: string) => entities(html.replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, " ").replace(/<\/(p|div|li|h[1-6]|tr|section|article)>|<br\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " "));
function ebook(bytes: Uint8Array) {
  return parts(bytes, /\.(x?html?)$/i).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((p) => fromHtml(p.xml).trim()).filter(Boolean).join("\n\n");
}

/** The words of a rich-text (.rtf) file: the formatting codes, font tables and embedded pictures are dropped. */
function richText(src: string) {
  let out = "";
  const skip: boolean[] = [false];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "{") { skip.push(skip[skip.length - 1] || /^\\(\*|fonttbl|colortbl|stylesheet|info|pict|object|header|footer|themedata|datastore|generator)/.test(src.slice(i + 1, i + 14))); continue; }
    if (c === "}") { if (skip.length > 1) skip.pop(); continue; }
    const quiet = skip[skip.length - 1];
    if (c !== "\\") { if (!quiet && c !== "\r" && c !== "\n") out += c; continue; }
    const next = src[i + 1] ?? "";
    if (next === "'") { if (!quiet) out += new TextDecoder("windows-1252").decode(Uint8Array.of(parseInt(src.slice(i + 2, i + 4), 16) || 32)); i += 3; continue; }
    if (/[\\{}]/.test(next)) { if (!quiet) out += next; i++; continue; }
    const word = src.slice(i + 1, i + 40).match(/^([a-z]+)(-?\d+)? ?/i);
    if (!word) { i++; continue; }
    i += word[0].length;
    if (quiet) continue;
    if (word[1] === "u" && word[2]) { out += String.fromCodePoint((Number(word[2]) + 65536) % 65536); if (src[i + 1] === "?") i++; }
    else if (["par", "line", "row", "sect", "page"].includes(word[1])) out += "\n";
    else if (word[1] === "tab" || word[1] === "cell") out += "\t";
  }
  return out;
}

/** Plain text, whatever it is called (.sql, .py, .log, no ending at all): told apart from other files by what is in it. */
function plain(bytes: Uint8Array): string | null {
  if (!bytes.length) return "";
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(bytes);
  const head = bytes.subarray(0, 200_000);
  let zeros = 0, odd = 0;
  for (let i = 0; i < head.length; i++) if (head[i] === 0) { zeros++; if (i % 2) odd++; }
  // Every other byte empty: text saved two bytes to a letter, without the mark that says so.
  if (zeros > head.length * 0.3 && odd > zeros * 0.9) return new TextDecoder("utf-16le").decode(bytes);
  if (zeros > head.length * 0.3 && odd < zeros * 0.1) return new TextDecoder("utf-16be").decode(bytes);
  const strange = (t: string) => { let n = 0; for (let i = 0; i < t.length; i++) { const k = t.charCodeAt(i); if (k === 0xfffd || (k < 32 && k !== 9 && k !== 10 && k !== 13 && k !== 12 && k !== 27)) n++; } return n / Math.max(1, t.length); };
  if (strange(new TextDecoder("utf-8").decode(head)) < 0.01) return new TextDecoder("utf-8").decode(bytes);
  if (strange(new TextDecoder("windows-1252").decode(head)) < 0.002) return new TextDecoder("windows-1252").decode(bytes);
  return null;
}

/** What can be saved from a file with no open format (old Word, PowerPoint and Excel, Outlook messages): the runs of readable words in it. */
function salvage(bytes: Uint8Array) {
  const runs: string[] = [];
  const keep = (run: string) => {
    // Padding (the same character over and over) is cut out before a run is judged.
    const t = run.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]+/g, " ").replace(/([^A-Za-z0-9\s])\1{3,}/g, " ").replace(/\s+/g, " ").trim();
    const plainish = t.match(/[A-Za-z0-9 .,;:'"()\-\u0400-\u04ff]/g)?.length ?? 0;
    if (t.length < 4 || !/[A-Za-zÀ-ɏ\u0400-\u9fff]{3}/.test(t) || plainish < t.length * 0.85) return;
    // A short run only counts when it is a clean word or number, as in a spreadsheet cell.
    if (t.length < 8 && !/^[A-Za-z][A-Za-z0-9 ]+$/.test(t)) return;
    // Picture data and letters read one byte out of step come out as rows of rare characters or tripled letters; those are not words.
    if (/[\u3000-\u9fff]/.test(t) || /([A-Za-z])\1\1/.test(t)) return;
    runs.push(t);
  };
  const wide = new TextDecoder("utf-16le").decode(bytes.subarray(0, bytes.length - (bytes.length % 2)));
  for (const m of wide.matchAll(/[\t\r\n\x20-\x7e\u00a0-\u024f\u0400-\u04ff\u2010-\u2026\u3000-\u9fff]{4,}/g)) keep(m[0]);
  const narrow = new TextDecoder("windows-1252").decode(bytes);
  for (const m of narrow.matchAll(/[\t\r\n\x20-\x7e\u00a0-\u00ff\u2010-\u2026]{4,}/g)) keep(m[0]);
  const seen = new Set<string>();
  return runs.filter((r) => !seen.has(r) && seen.add(r)).join("\n");
}

const tidy = (text: string) => text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
const starts = (bytes: Uint8Array, sig: number[]) => sig.every((b, i) => bytes[i] === b);
const NOT_WORDS = /^(mp[34]|m4[av]|mov|avi|mkv|webm|wav|flac|ogg|aac|exe|dll|dmg|iso|bin|so|dylib|class|woff2?|ttf|otf|psd|ai|sketch|fig|heic|tiff?|bmp|ico)$/;

/**
 * The text of any file that holds words: PDF, Word, PowerPoint, Excel, OpenDocument, rich text, e-books, web pages,
 * zip folders of those, and every kind of plain text (code, SQL, logs, data). Throws a plain reason when there is nothing to read.
 */
export async function documentText(name: string, bytes: Uint8Array, depth = 0): Promise<string> {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const isZip = starts(bytes, [0x50, 0x4b, 0x03, 0x04]);
  const isPdf = starts(bytes, [0x25, 0x50, 0x44, 0x46]);
  const none = () => new Error(isPdf ? (hasLLM() ? "no words could be read from it, not even from its pages as pictures." : "it is a scan (pictures of pages), and those are read by the connected model. Connect one under Brain first.") : "no text was found in it.");
  const checked = (text: string) => { const t = tidy(text); if (t.replace(/(Page|Slide|Sheet) \d+/g, "").trim().length < 20) throw none(); return t; };

  if (isPdf || ext === "pdf") return checked(await pdf(bytes));
  if (starts(bytes, [0x1f, 0x8b]) && depth < 2) {
    const { gunzipSync } = await import("fflate");
    let inner: Uint8Array;
    try { inner = gunzipSync(bytes); } catch { throw new Error("the file could not be unpacked. It may be damaged."); }
    return documentText(name.replace(/\.(gz|tgz)$/i, ""), inner, depth + 1);
  }
  if (isZip) {
    const names = Object.keys(listed(bytes));
    const has = (start: string) => names.some((n) => n.startsWith(start));
    if (has("word/")) return checked(word(bytes));
    if (has("ppt/")) return checked(slides(bytes));
    if (has("xl/")) return checked(sheets(bytes));
    if (names.includes("content.xml")) return checked(openDocument(bytes));
    if (ext === "epub" || names.includes("META-INF/container.xml")) return checked(ebook(bytes));
    // A zipped folder: each file in it that holds words is read in turn.
    if (depth > 0) throw new Error("it is a zip inside a zip, which is not opened.");
    let files: Record<string, Uint8Array>;
    try { files = unzipSync(bytes, { filter: (f) => !f.name.endsWith("/") && !/(^|\/)(\.|__MACOSX)/.test(f.name) && f.originalSize < 8_000_000 }); } catch { throw new Error("the file could not be opened. It may be damaged or protected with a password."); }
    const read: string[] = [];
    for (const [inside, data] of Object.entries(files).slice(0, 60)) {
      try { read.push(`File: ${inside}\n${await documentText(inside, data, depth + 1)}`); } catch { /* a file with no words in it */ }
    }
    if (!read.length) throw new Error("nothing in that zip holds readable text.");
    return read.join("\n\n");
  }
  if (starts(bytes, [0x7b, 0x5c, 0x72, 0x74, 0x66]) || ext === "rtf") return checked(richText(new TextDecoder("windows-1252").decode(bytes)));

  const text = plain(bytes);
  if (text !== null) {
    const t = tidy(/^(html?|xhtml)$/.test(ext) || /^\s*<(!doctype html|html)\b/i.test(text.slice(0, 300)) ? fromHtml(text) : text);
    if (!t) throw new Error("it is empty.");
    return t;
  }
  if (NOT_WORDS.test(ext) || /^(image|audio|video)\//.test(mime(bytes))) throw new Error(`it is ${/^(mp4|mov|avi|mkv|webm|m4v)$/.test(ext) ? "a video" : /^(mp3|wav|flac|ogg|aac|m4a)$/.test(ext) ? "a sound recording" : "a file"} with no words in it to read.`);
  // Old Word, PowerPoint and Excel files, Outlook messages and other closed formats: the readable words are pulled out.
  const saved = tidy(salvage(bytes));
  if (saved.replace(/\s/g, "").length < 40) throw new Error("no readable text was found in it. If it is a document, save it as a PDF and add that.");
  return `(Read roughly from a .${ext || "binary"} file: the words are here, but the layout is lost and a few stray characters are normal.)\n${saved}`;
}

/** The names of the files in a zip, without unpacking any of them. */
function listed(bytes: Uint8Array) {
  const names: Record<string, true> = {};
  try { unzipSync(bytes, { filter: (f) => { names[f.name] = true; return false; } }); } catch { throw new Error("the file could not be opened. It may be damaged or protected with a password."); }
  return names;
}
const mime = (b: Uint8Array) => (starts(b, [0x89, 0x50, 0x4e, 0x47]) || starts(b, [0xff, 0xd8, 0xff]) || starts(b, [0x47, 0x49, 0x46]) ? "image/x" : starts(b, [0x49, 0x44, 0x33]) || starts(b, [0x52, 0x49, 0x46, 0x46]) ? "audio/x" : b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70 ? "video/x" : "");
