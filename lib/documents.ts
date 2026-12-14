import fs from "node:fs";
import path from "node:path";
import { strToU8, zipSync, zlibSync } from "fflate";
import * as store from "./store";
import { currentWorkspace, PUBLIC_DEMO } from "./session";

// Files Crest writes when asked for a document: a Word file, a PowerPoint deck, an Excel workbook, a PDF, a CSV, a web page or plain text.
// The model writes the content as Markdown; this turns it into the file and keeps it next to the database for download.

const DIR = path.resolve(/*turbopackIgnore: true*/ process.env.HUB_DATA_DIR || ".data", "documents");
const KEEP = 200;
export const DOC_FORMATS = { docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pdf: "application/pdf", md: "text/markdown; charset=utf-8", txt: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8", html: "text/html; charset=utf-8" } as const;
export type DocFormat = keyof typeof DOC_FORMATS;
export type MadeDoc = { id: string; name: string; title: string; format: DocFormat; size: number; createdAt: string; createdBy?: string };

const safeWs = (workspace: string) => workspace.replace(/[^\w-]/g, "_");
const fileOf = (doc: MadeDoc, workspace = currentWorkspace()) => path.join(DIR, safeWs(workspace), `${doc.id}.${doc.format}`);
const list = () => store.read<MadeDoc[]>("documents", []);

// ---- Markdown, read into blocks ----

type Span = { text: string; bold?: boolean; italic?: boolean };
type Block = { kind: "heading"; level: number; spans: Span[] } | { kind: "para"; spans: Span[] } | { kind: "item"; mark: string; depth: number; spans: Span[] } | { kind: "table"; rows: Span[][][] } | { kind: "rule" };

function spans(text: string): Span[] {
  const out: Span[] = [];
  const clean = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => (label === url ? url : `${label} (${url})`)).replace(/`([^`]+)`/g, "$1");
  for (const part of clean.split(/(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|(?<![A-Za-z0-9])_[^_\s][^_]*_(?![A-Za-z0-9]))/g)) {
    if (!part) continue;
    if (/^\*\*\*.+\*\*\*$/.test(part)) out.push({ text: part.slice(3, -3), bold: true, italic: true });
    else if (/^(\*\*.+\*\*|__.+__)$/.test(part)) out.push({ text: part.slice(2, -2), bold: true });
    else if (/^(\*.+\*|_.+_)$/.test(part)) out.push({ text: part.slice(1, -1), italic: true });
    else out.push({ text: part });
  }
  return out;
}

function blocks(markdown: string): Block[] {
  const out: Block[] = [];
  const lines = markdown.replace(/\r/g, "").split("\n");
  let para: string[] = [];
  const flush = () => { if (para.length) out.push({ kind: "para", spans: spans(para.join(" ")) }); para = []; };
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => spans(c.trim()));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/);
    const item = line.match(/^(\s*)([-*•]|\d+[.)])\s+(.*)$/);
    if (!line.trim()) flush();
    else if (/^\s*```/.test(line)) flush();
    else if (heading) { flush(); out.push({ kind: "heading", level: Math.min(3, heading[1].length), spans: spans(heading[2]) }); }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push({ kind: "rule" }); }
    else if (line.includes("|") && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "")) {
      flush();
      const rows = [cells(line)];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
      i--;
      out.push({ kind: "table", rows });
    } else if (item) { flush(); out.push({ kind: "item", mark: /\d/.test(item[2]) ? item[2].replace(")", ".") : "•", depth: Math.min(3, Math.floor(item[1].replace(/\t/g, "  ").length / 2)), spans: spans(item[3]) }); }
    else if (/^\s*>\s?/.test(line)) para.push(line.replace(/^\s*>\s?/, ""));
    else para.push(line.trim());
  }
  flush();
  return out;
}
const plainOf = (s: Span[]) => s.map((x) => x.text).join("");

// ---- Word ----

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
const run = (s: Span, more = "") => `<w:r><w:rPr>${s.bold ? "<w:b/>" : ""}${s.italic ? "<w:i/>" : ""}${more}</w:rPr><w:t xml:space="preserve">${esc(s.text)}</w:t></w:r>`;

function docx(title: string, body: Block[]) {
  const p = (inner: string, props = "") => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}${inner}</w:p>`;
  const parts = body.map((b) => {
    if (b.kind === "heading") return p(b.spans.map((s) => run(s)).join(""), `<w:pStyle w:val="Heading${b.level}"/>`);
    if (b.kind === "para") return p(b.spans.map((s) => run(s)).join(""));
    if (b.kind === "rule") return p("", `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BBBBBB"/></w:pBdr>`);
    if (b.kind === "item") return p(`<w:r><w:t xml:space="preserve">${esc(b.mark)}</w:t></w:r><w:r><w:tab/></w:r>${b.spans.map((s) => run(s)).join("")}`, `<w:tabs><w:tab w:val="left" w:pos="${360 + (b.depth + 1) * 360}"/></w:tabs><w:spacing w:after="60"/><w:ind w:left="${360 + (b.depth + 1) * 360}" w:hanging="360"/>`);
    const cols = Math.max(...b.rows.map((r) => r.length));
    const width = Math.floor(9000 / cols);
    return `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BBBBBB"/>`).join("")}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>${b.rows.map((row, r) => `<w:tr>${Array.from({ length: cols }, (_, c) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${r === 0 ? `<w:shd w:val="clear" w:color="auto" w:fill="EEEEEE"/>` : ""}</w:tcPr>${p((row[c] ?? []).map((s) => run(r === 0 ? { ...s, bold: true } : s)).join(""), `<w:spacing w:after="0"/>`)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${p("")}`;
  }).join("");
  const ns = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
  const style = (id: string, name: string, size: number, extra = "", before = 240) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="100"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/>${extra}</w:rPr></w:style>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "docProps/core.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title></cp:coreProperties>`,
    "word/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style("Title", "Title", 44, "", 0)}${style("Heading1", "heading 1", 32)}${style("Heading2", "heading 2", 26)}${style("Heading3", "heading 3", 23)}</w:styles>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${ns}><w:body>${p(run({ text: title }), `<w:pStyle w:val="Title"/>`)}${parts}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  };
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))));
}

// ---- PDF (the two fonts every reader has built in, so nothing needs embedding) ----

// Helvetica letter widths for the characters from space to ~, in thousandths of the font size.
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
// Characters outside Latin-1 that the built-in fonts still have, at their place in the Windows character set.
const EXTRA: Record<string, number> = { "€": 128, "‚": 130, "„": 132, "…": 133, "‘": 145, "’": 146, "“": 147, "”": 148, "•": 149, "–": 150, "—": 151, "™": 153, "→": 45, "✓": 43, " ": 32, " ": 32, " ": 32, "−": 45 };
const code = (ch: string) => { const k = ch.charCodeAt(0); return EXTRA[ch] ?? (k >= 32 && k <= 126 ? k : k >= 161 && k <= 255 ? k : 63); };
const widthOf = (text: string, size: number, bold: boolean) => [...text].reduce((w, ch) => { const k = code(ch); return w + (k <= 126 ? WIDTHS[k - 32] : k === 149 ? 350 : k >= 145 && k <= 148 ? 280 : k === 151 || k === 133 || k === 153 ? 1000 : 556); }, 0) * size / 1000 * (bold ? 1.07 : 1);
const pdfText = (text: string) => `(${[...text].map((ch) => { const k = code(ch); return k === 40 || k === 41 || k === 92 ? `\\${String.fromCharCode(k)}` : k > 126 ? `\\${k.toString(8)}` : String.fromCharCode(k); }).join("")})`;

function pdf(title: string, body: Block[]) {
  const W = 612, H = 792, M = 64, wide = W - M * 2;
  const pages: string[][] = [[]];
  let y = H - M;
  const room = (need: number) => { if (y - need < M) { pages.push([]); y = H - M; } };
  const font = (s: Span) => (s.bold && s.italic ? "F4" : s.bold ? "F2" : s.italic ? "F3" : "F1");
  /** Lays words out in lines no wider than the space given, and draws them. */
  const write = (content: Span[], size: number, opts: { left?: number; width?: number; after?: number; lead?: string } = {}) => {
    const left = M + (opts.left ?? 0), width = opts.width ?? wide - (opts.left ?? 0), gap = size * 1.42;
    const words = content.flatMap((s) => s.text.split(/(\s+)/).filter(Boolean).map((w) => ({ ...s, text: /^\s+$/.test(w) ? " " : w })));
    let line: Span[] = [], used = 0, first = true;
    const out = () => {
      while (line.length && line[line.length - 1].text === " ") line.pop();
      room(gap);
      y -= gap;
      const ops = [`BT`];
      if (first && opts.lead) ops.push(`/F1 ${size} Tf 1 0 0 1 ${(left - 14).toFixed(1)} ${y.toFixed(1)} Tm ${pdfText(opts.lead)} Tj`);
      ops.push(`1 0 0 1 ${left.toFixed(1)} ${y.toFixed(1)} Tm`);
      for (const s of line) ops.push(`/${font(s)} ${size} Tf ${pdfText(s.text)} Tj`);
      ops.push("ET");
      pages[pages.length - 1].push(ops.join(" "));
      line = []; used = 0; first = false;
    };
    for (const word of words) {
      let text = word.text;
      const bold = Boolean(word.bold);
      if (text === " " && !line.length) continue;
      // A single word wider than the line (a long address) is cut to fit.
      while (widthOf(text, size, bold) > width) {
        let n = text.length - 1;
        while (n > 1 && widthOf(text.slice(0, n), size, bold) > width - used) n--;
        if (used && n <= 1) { out(); continue; }
        line.push({ ...word, text: text.slice(0, n) }); out(); text = text.slice(n);
      }
      const w = widthOf(text, size, bold);
      if (used + w > width && line.length) { out(); if (text === " ") continue; }
      line.push({ ...word, text }); used += w;
    }
    if (line.length) out();
    y -= opts.after ?? size * 0.6;
  };
  write([{ text: title, bold: true }], 22, { after: 14 });
  for (const b of body) {
    if (b.kind === "heading") { const size = [17, 14, 12][b.level - 1]; room(size * 3.5); y -= size * 0.5; write(b.spans.map((s) => ({ ...s, bold: true })), size, { after: size * 0.4 }); }
    else if (b.kind === "para") write(b.spans, 11);
    else if (b.kind === "item") write(b.spans, 11, { left: 18 + b.depth * 16 + (b.mark.length > 2 ? 6 : 0), lead: b.mark, after: 3 });
    else if (b.kind === "rule") { room(16); y -= 8; pages[pages.length - 1].push(`0.75 G 0.6 w ${M} ${y.toFixed(1)} m ${W - M} ${y.toFixed(1)} l S 0 G`); y -= 8; }
    else {
      const cols = Math.max(...b.rows.map((r) => r.length)), cw = wide / cols;
      for (const [r, row] of b.rows.entries()) {
        // Each cell is written in its own column; the row ends below the tallest one.
        room(40);
        const top = y, page = pages.length;
        let low = y;
        for (let c = 0; c < cols; c++) {
          y = top;
          if (pages.length !== page) break;
          write((row[c] ?? []).map((s) => (r === 0 ? { ...s, bold: true } : s)), 9.5, { left: c * cw + 4, width: cw - 8, after: 4 });
          if (pages.length === page) low = Math.min(low, y);
        }
        y = pages.length === page ? low : y;
        pages[pages.length - 1].push(`0.75 G 0.5 w ${M} ${y.toFixed(1)} m ${W - M} ${y.toFixed(1)} l S 0 G`);
      }
      y -= 8;
    }
  }
  const objects: Buffer[] = [];
  const add = (body: string | Buffer) => objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"));
  const kids = pages.map((_, i) => `${7 + i * 2} 0 R`).join(" ");
  add(`<< /Type /Catalog /Pages 2 0 R >>`);
  add(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  for (const name of ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"]) add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`);
  for (const [i, ops] of pages.entries()) {
    const stream = Buffer.from(zlibSync(Buffer.from(`${ops.join("\n")}\nBT /F1 8 Tf 0.5 g 1 0 0 1 ${W - M - 30} 36 Tm (${i + 1} / ${pages.length}) Tj ET`, "latin1")));
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> /Contents ${8 + i * 2} 0 R >>`);
    add(Buffer.concat([Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), stream, Buffer.from("\nendstream", "latin1")]));
  }
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  const at: number[] = [];
  let pos = chunks[0].length;
  for (const [i, body] of objects.entries()) {
    at.push(pos);
    const piece = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), body, Buffer.from("\nendobj\n", "latin1")]);
    chunks.push(piece); pos += piece.length;
  }
  chunks.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info << /Title ${pdfText(title)} >> >>\nstartxref\n${pos}\n%%EOF\n`, "latin1"));
  return Buffer.concat(chunks);
}

// ---- Excel ----

/** A workbook: each table in the content becomes a sheet, named by the heading above it. Numbers stay numbers. */
function xlsx(title: string, body: Block[], raw: string) {
  const sheets: { name: string; rows: string[][] }[] = [];
  let heading = "";
  for (const b of body) {
    if (b.kind === "heading") heading = plainOf(b.spans);
    if (b.kind === "table") { sheets.push({ name: heading, rows: b.rows.map((r) => r.map(plainOf)) }); heading = ""; }
  }
  // No table at all: comma-separated rows as they are, or else one line to a row.
  if (!sheets.length) sheets.push({ name: title, rows: raw.split("\n").filter((l) => l.trim()).map((l) => (l.includes(",") ? l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((c) => c.trim().replace(/^"|"$/g, "").replace(/""/g, '"')) : [l.replace(/^\s*(#{1,6}|[-*•])\s+/, "").replace(/\*\*/g, "")])) });
  const used = new Set<string>();
  const named = sheets.map((sh, i) => {
    let name = (sh.name || `Sheet ${i + 1}`).replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 28) || `Sheet ${i + 1}`;
    while (used.has(name.toLowerCase())) name = `${name.slice(0, 25)} ${i + 1}`;
    used.add(name.toLowerCase());
    return { ...sh, name };
  });
  const col = (n: number) => { let out = ""; for (let k = n + 1; k > 0; k = Math.floor((k - 1) / 26)) out = String.fromCharCode(65 + ((k - 1) % 26)) + out; return out; };
  const sheet = (rows: string[][]) => {
    const cols = Math.max(1, ...rows.map((r) => r.length));
    const widths = Array.from({ length: cols }, (_, c) => Math.min(60, Math.max(10, ...rows.map((r) => (r[c] ?? "").length + 2))));
    const cell = (v: string, r: number, c: number) => {
      const ref = `${col(c)}${r + 1}`, number = v.trim().replace(/,(?=\d{3}\b)/g, "");
      if (r > 0 && /^-?\d+(\.\d+)?$/.test(number) && number.length < 16 && !/^0\d/.test(number)) return `<c r="${ref}"><v>${number}</v></c>`;
      return v ? `<c r="${ref}" t="inlineStr"${r === 0 ? ' s="1"' : ' s="2"'}><is><t xml:space="preserve">${esc(v)}</t></is></c>` : "";
    };
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join("")}</row>`).join("")}</sheetData></worksheet>`;
  };
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${named.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${named.map((sh, i) => `<sheet name="${esc(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${named.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEEEEE"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  };
  named.forEach((sh, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = sheet(sh.rows); });
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))));
}

// ---- PowerPoint ----

/** A slide deck: a title slide, then one slide for each heading with what is under it. A long section runs on to further slides. */
function pptx(title: string, body: Block[]) {
  type Slide = { title: string; parts: Block[] };
  const slides: Slide[] = [];
  let lead: Block[] = [];
  for (const b of body) {
    if (b.kind === "rule") continue;
    if (b.kind === "heading") slides.push({ title: plainOf(b.spans), parts: [] });
    else if (slides.length) slides[slides.length - 1].parts.push(b);
    else lead.push(b);
  }
  // Words before the first heading sit under the title on the first slide when short, or get a slide of their own.
  const subtitle = lead.length === 1 && lead[0].kind === "para" && plainOf(lead[0].spans).length < 220 ? plainOf(lead[0].spans) : "";
  if (!subtitle && lead.length) slides.unshift({ title: "Overview", parts: lead });
  // What fits on one slide: about twelve lines of words, or one table.
  const weight = (b: Block) => (b.kind === "table" ? 99 : b.kind === "heading" || b.kind === "rule" ? 1 : Math.ceil(plainOf(b.spans).length / 85) + (b.kind === "para" ? 0.4 : 0));
  const fitted: Slide[] = [];
  for (const sl of slides) {
    let now: Block[] = [], load = 0, n = 0;
    const push = () => { if (now.length || !n) fitted.push({ title: n ? `${sl.title} (continued)` : sl.title, parts: now }); n++; now = []; load = 0; };
    for (const b of sl.parts) {
      if (b.kind === "table") { if (now.length) push(); for (let r = 1; r < b.rows.length || r === 1; r += 7) { now = [{ kind: "table", rows: [b.rows[0], ...b.rows.slice(r, r + 7)] }]; push(); } continue; }
      if (load + weight(b) > 12 && now.length) push();
      now.push(b); load += weight(b);
    }
    push();
  }
  const EMU = 12700, SW = 12192000, SH = 6858000, LEFT = 685800, WIDE = SW - LEFT * 2;
  const r = (s: Span, size: number, color = "262626") => `<a:r><a:rPr lang="en-US" sz="${size * 100}"${s.bold ? ' b="1"' : ""}${s.italic ? ' i="1"' : ""} dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${esc(s.text)}</a:t></a:r>`;
  const para = (b: Block) => {
    if (b.kind === "item") { const ind = 342900, left = ind + b.depth * 342900; return `<a:p><a:pPr marL="${left}" indent="-${ind}"><a:spcAft><a:spcPts val="600"/></a:spcAft>${b.mark === "•" ? `<a:buFont typeface="Arial"/><a:buChar char="•"/>` : `<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod" startAt="${parseInt(b.mark, 10) || 1}"/>`}</a:pPr>${b.spans.map((s) => r(s, 18)).join("")}</a:p>`; }
    if (b.kind === "para") return `<a:p><a:pPr marL="0" indent="0"><a:spcAft><a:spcPts val="900"/></a:spcAft><a:buNone/></a:pPr>${b.spans.map((s) => r(s, 18)).join("")}</a:p>`;
    return "";
  };
  const box = (id: number, name: string, x: number, y: number, w: number, h: number, inner: string, ph = "", anchor = "t") => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr${ph ? "><a:spLocks noGrp=\"1\"/></p:cNvSpPr>" : ' txBox="1"/>'}<p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${inner}</p:txBody></p:sp>`;
  const table = (id: number, rows: Span[][][], y: number) => {
    const cols = Math.max(...rows.map((row) => row.length)), cw = Math.floor(WIDE / cols), size = cols > 4 || rows.length > 6 ? 12 : 14;
    const line = (side: string) => `<a:ln${side} w="9525"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:ln${side}>`;
    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${LEFT}" y="${y}"/><a:ext cx="${cw * cols}" cy="${rows.length * 420000}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${Array.from({ length: cols }, () => `<a:gridCol w="${cw}"/>`).join("")}</a:tblGrid>${rows.map((row, i) => `<a:tr h="420000">${Array.from({ length: cols }, (_, c) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr marL="0" indent="0"><a:buNone/></a:pPr>${(row[c] ?? []).map((s) => r(i === 0 ? { ...s, bold: true } : s, size)).join("") || `<a:endParaRPr lang="en-US" sz="${size * 100}"/>`}</a:p></a:txBody><a:tcPr marL="91440" marR="91440" marT="64008" marB="64008">${line("L")}${line("R")}${line("T")}${line("B")}<a:solidFill><a:srgbClr val="${i === 0 ? "E7E6E6" : "FFFFFF"}"/></a:solidFill></a:tcPr></a:tc>`).join("")}</a:tr>`).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  };
  const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
  const tree = (inner: string) => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${inner}</p:spTree></p:cSld>`;
  const slideXml = (inner: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}>${tree(inner)}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  const heading = (text: string, size: number, y: number, h: number, anchor = "b") => box(2, "Title", LEFT, y, WIDE, h, `<a:p><a:pPr algn="l"/>${r({ text, bold: true }, size, "111111")}</a:p>`, `<p:ph type="title"/>`, anchor);
  const accent = `<p:sp><p:nvSpPr><p:cNvPr id="9" name="Accent"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${LEFT}" y="${1420000}"/><a:ext cx="${900000}" cy="${38100}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="2456F0"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
  const pages = [
    slideXml(heading(title, 40, 1900000, 1700000) + (subtitle ? box(3, "Subtitle", LEFT, 3800000, WIDE, 1400000, `<a:p><a:pPr marL="0" indent="0"><a:buNone/></a:pPr>${r({ text: subtitle }, 20, "595959")}</a:p>`) : "")),
    ...fitted.map((sl) => {
      const words = sl.parts.filter((b) => b.kind !== "table"), tables = sl.parts.filter((b) => b.kind === "table");
      return slideXml(heading(sl.title, 28, 520000, 800000) + accent + (words.length ? box(3, "Content", LEFT, 1700000, WIDE, SH - 1700000 - 560000, words.map(para).join("")) : "") + tables.map((t, i) => (t.kind === "table" ? table(4 + i, t.rows, 1700000) : "")).join(""));
    }),
  ];
  const rels = (items: [string, string][]) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`;
  const fill = `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>`, ln = `<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>`, fx = `<a:effectStyle><a:effectLst/></a:effectStyle>`;
  const levels = (size: number) => ["lvl1pPr", "lvl2pPr", "lvl3pPr", "lvl4pPr"].map((l, i) => `<a:${l} marL="${342900 * (i + 1)}" indent="-342900" algn="l"><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="${(size - i * 2) * 100}"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:${l}>`).join("");
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${pages.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("")}</Types>`,
    "_rels/.rels": rels([["officeDocument", "ppt/presentation.xml"]]),
    "ppt/presentation.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${pages.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${SW}" cy="${SH}"/><p:notesSz cx="${SH}" cy="${9144000}"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rels([["slideMaster", "slideMasters/slideMaster1.xml"], ["theme", "theme/theme1.xml"], ...pages.map((_, i) => ["slide", `slides/slide${i + 1}.xml`] as [string, string])]),
    "ppt/theme/theme1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Ripple"><a:themeElements><a:clrScheme name="Ripple"><a:dk1><a:srgbClr val="111111"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="2456F0"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Ripple"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Ripple"><a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst><a:lnStyleLst>${ln}${ln}${ln}</a:lnStyleLst><a:effectStyleLst>${fx}${fx}${fx}</a:effectStyleLst><a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
    "ppt/slideMasters/slideMaster1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${LEFT}" y="520000"/><a:ext cx="${WIDE}" cy="800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr anchor="b"/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="2800" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${levels(18)}</p:bodyStyle><p:otherStyle><a:lvl1pPr marL="0" indent="0" algn="l"><a:buNone/><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": rels([["slideLayout", "../slideLayouts/slideLayout1.xml"], ["theme", "../theme/theme1.xml"]]),
    "ppt/slideLayouts/slideLayout1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout ${NS} type="titleOnly" preserve="1"><p:cSld name="Title Only"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels([["slideMaster", "../slideMasters/slideMaster1.xml"]]),
  };
  pages.forEach((xml, i) => { files[`ppt/slides/slide${i + 1}.xml`] = xml; files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = rels([["slideLayout", "../slideLayouts/slideLayout1.xml"]]); });
  void EMU;
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))));
}

// ---- The simple ones ----

function html(title: string, body: Block[]) {
  const inl = (s: Span[]) => s.map((x) => { const t = esc(x.text); return x.bold && x.italic ? `<b><i>${t}</i></b>` : x.bold ? `<b>${t}</b>` : x.italic ? `<i>${t}</i>` : t; }).join("");
  const parts: string[] = [];
  let open = "";
  const close = () => { if (open) parts.push(`</${open}>`); open = ""; };
  for (const b of body) {
    if (b.kind === "item") { const tag = b.mark === "•" ? "ul" : "ol"; if (open !== tag) { close(); parts.push(`<${tag}>`); open = tag; } parts.push(`<li>${inl(b.spans)}</li>`); continue; }
    close();
    if (b.kind === "heading") parts.push(`<h${b.level + 1}>${inl(b.spans)}</h${b.level + 1}>`);
    else if (b.kind === "para") parts.push(`<p>${inl(b.spans)}</p>`);
    else if (b.kind === "rule") parts.push("<hr>");
    else parts.push(`<table>${b.rows.map((row, r) => `<tr>${row.map((c) => `<t${r ? "d" : "h"}>${inl(c)}</t${r ? "d" : "h"}>`).join("")}</tr>`).join("")}</table>`);
  }
  close();
  return Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:16px/1.55 Georgia,serif;max-width:760px;margin:48px auto;padding:0 20px;color:#1c1c1c}h1,h2,h3,h4{font-family:Helvetica,Arial,sans-serif;line-height:1.25}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:6px 10px;text-align:left;vertical-align:top}th{background:#eee}</style></head><body><h1>${esc(title)}</h1>${parts.join("\n")}</body></html>`);
}

/** A spreadsheet: the first table in the content, or the content itself when it is already rows of comma-separated values. */
function csv(content: string, body: Block[]) {
  const table = body.find((b) => b.kind === "table");
  if (!table || table.kind !== "table") return Buffer.from(`﻿${content.trim()}\n`);
  const cell = (s: Span[]) => { const t = plainOf(s); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  return Buffer.from(`﻿${table.rows.map((r) => r.map(cell).join(",")).join("\n")}\n`);
}

/** Writes the file and keeps it. The content is Markdown: headings, lists, bold and tables carry over into the file. */
export function createDocument(input: { title: string; format?: string; content: string }, createdBy?: string): MadeDoc {
  if (PUBLIC_DEMO) throw new Error("The public demo doesn't store files. Run the hub yourself to have Crest write documents.");
  const title = String(input.title || "Document").replace(/[\r\n]+/g, " ").trim().slice(0, 140) || "Document";
  const format = (Object.keys(DOC_FORMATS).includes(String(input.format)) ? input.format : "docx") as DocFormat;
  // The title is put at the top of the file, so a first heading that repeats it is dropped.
  const content = String(input.content ?? "").trim();
  if (content.length < 10) throw new Error("There is nothing to put in the document. Send the full content.");
  if (content.length > 400_000) throw new Error("That is too long for one document. Split it.");
  let body = blocks(content), words = content;
  if (body[0]?.kind === "heading" && plainOf(body[0].spans).trim().toLowerCase() === title.toLowerCase()) { body = body.slice(1); words = content.split("\n").slice(1).join("\n").trim(); }
  const bytes = format === "docx" ? docx(title, body) : format === "pptx" ? pptx(title, body) : format === "xlsx" ? xlsx(title, body, words) : format === "pdf" ? pdf(title, body) : format === "html" ? html(title, body) : format === "csv" ? csv(words, body) : Buffer.from(format === "md" ? `# ${title}\n\n${words}\n` : `${title}\n\n${words.replace(/^\s{0,3}#{1,6}\s+/gm, "").replace(/\*\*([^*]+)\*\*/g, "$1")}\n`);
  const doc: MadeDoc = { id: store.id("doc"), name: `${title.replace(/[^\w\s.-]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) || "Document"}.${format}`, title, format, size: bytes.length, createdAt: new Date().toISOString(), ...(createdBy ? { createdBy } : {}) };
  const file = fileOf(doc);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  const all = [doc, ...list()];
  // Only the latest are kept; an older file goes when it falls off the end.
  for (const old of all.slice(KEEP)) fs.rmSync(fileOf(old), { force: true });
  store.write("documents", all.slice(0, KEEP));
  return doc;
}

export const listDocuments = () => list();
export function readDocument(id: string): { doc: MadeDoc; bytes: Buffer } | null {
  const doc = list().find((d) => d.id === id);
  if (!doc) return null;
  try { return { doc, bytes: fs.readFileSync(fileOf(doc)) }; } catch { return null; }
}
export function deleteDocument(id: string) {
  const doc = list().find((d) => d.id === id);
  if (!doc) return;
  fs.rmSync(fileOf(doc), { force: true });
  store.write("documents", list().filter((d) => d.id !== id));
}
export function purgeDocuments(workspace: string) {
  fs.rmSync(path.join(DIR, safeWs(workspace)), { recursive: true, force: true });
}
