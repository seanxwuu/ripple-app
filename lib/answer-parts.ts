/**
 * An answer from Crest split into its parts (headings, paragraphs, lists, rules), so the chat can show it
 * formatted and so "Copy" can take just the part meant to be used elsewhere: the draft, without the label above
 * it, the notes after it or the closing question.
 */
export type Part =
  | { kind: "h"; text: string }
  | { kind: "p"; lines: string[] }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "hr" };

/** The line of suggested next asks is for the message box, never part of the answer. */
export const withoutNext = (text: string) => text.replace(/\n?[ \t]*\**NEXT:\**[ \t]*[^\n]*\s*$/, "").trimEnd();

export function parts(text: string): Part[] {
  const out: Part[] = [];
  let list: { kind: "ul" | "ol"; items: string[] } | null = null;
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ kind: "p", lines: para });
    if (list) out.push(list);
    para = []; list = null;
  };
  for (const raw of withoutNext(text).split("\n")) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const heading = line.match(/^\s*#{1,4}\s+(.*)$/) ?? line.match(/^\s*\*\*([^*]+)\*\*:?\s*$/);
    if (!line.trim()) flush();
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push({ kind: "hr" }); }
    else if (heading) { flush(); out.push({ kind: "h", text: heading[1].replace(/\*\*/g, "") }); }
    else if (bullet || numbered) {
      const kind = bullet ? "ul" : "ol";
      if (para.length || (list && list.kind !== kind)) flush();
      (list ??= { kind, items: [] }).items.push((bullet ?? numbered)![1]);
    } else if (list && /^\s{2,}\S/.test(raw)) list.items[list.items.length - 1] += " " + line.trim();
    else { if (list) flush(); para.push(line); }
  }
  flush();
  return out;
}

const bare = (s: string) => s.replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/`([^`\n]+)`/g, "$1").replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)");

/** Where each numbered list starts counting: a list broken up only by its own bullet points carries on (1. … 2. … 3.). */
export function starts(list: Part[]): number[] {
  let n = 0;
  return list.map((p) => {
    if (p.kind === "ol") { const at = n + 1; n += p.items.length; return at; }
    if (p.kind !== "ul") n = 0;
    return 1;
  });
}

/** Plain text of some parts, ready to paste into an email or a document. */
export function plain(list: Part[]): string {
  const at = starts(list);
  return list.map((p, i) =>
    p.kind === "h" ? bare(p.text)
    : p.kind === "p" ? p.lines.map(bare).join("\n")
    : p.kind === "hr" ? "---"
    : p.kind === "ul" ? p.items.map((it) => `- ${bare(it)}`).join("\n")
    : p.items.map((it, k) => `${at[i] + k}. ${bare(it)}`).join("\n")).join("\n\n");
}

const size = (p: Part) => p.kind === "h" ? p.text.length : p.kind === "p" ? p.lines.join(" ").length : p.kind === "hr" ? 0 : p.items.join(" ").length;
const first = (p: Part | undefined) => !p ? "" : p.kind === "h" ? p.text : p.kind === "p" ? p.lines[0] : p.kind === "hr" ? "" : p.items[0];

const ASIDE = /^(notes?\b|a few notes|caveats?|before you (send|use|post)|things to (check|know|note)|what i (did|changed|assumed|left out)|assumptions|why (this|it) works|where this (came|comes) from|sources?( used)?$|heads up)/i;
const LABEL = /\b(draft|drafted|message|email|e-mail|reply|post|version|rewrite|rewritten|subject lines?|option|note|letter|brief|outline|script|here(’|')?s|here is)\b/i;
const OFFER = /^(want me to|would you like|should i|shall i|do you want|let me know|i can also|if you(’|')?d like|if you want|happy to|tell me if)/i;

/**
 * Which parts "Copy" takes: the first and last index, inclusive. It keeps the piece meant to be used (the draft)
 * and leaves out the label above it, anything after a dividing rule or a "Notes" heading, and a closing offer.
 * With nothing to leave out it is the whole answer.
 */
export function useful(list: Part[]): [number, number] {
  if (!list.length) return [0, -1];
  let from = 0, to = list.length - 1;
  // Dividing rules: keep the stretch with the most in it.
  const cuts = list.map((p, i) => (p.kind === "hr" ? i : -1)).filter((i) => i >= 0);
  if (cuts.length) {
    const edges = [-1, ...cuts, list.length];
    let best = -1;
    for (let k = 0; k < edges.length - 1; k++) {
      const a = edges[k] + 1, b = edges[k + 1] - 1;
      const weight = list.slice(a, b + 1).reduce((sum, p) => sum + size(p), 0);
      if (b >= a && weight > best) { best = weight; from = a; to = b; }
    }
  }
  // A "Notes" heading (or a short "Notes:" line) after the start ends the useful part.
  for (let i = from + 1; i <= to; i++) {
    const p = list[i];
    const label = p.kind === "h" ? p.text : p.kind === "p" && p.lines.length === 1 && p.lines[0].length < 60 && /:$/.test(p.lines[0]) ? p.lines[0] : "";
    if (label && ASIDE.test(label.replace(/\*\*/g, "").trim())) { to = i - 1; break; }
  }
  // A closing offer or question to the reader.
  while (to > from) {
    const p = list[to];
    const line = p.kind === "p" ? p.lines.join(" ").replace(/\*\*/g, "").trim() : "";
    if (p.kind === "p" && p.lines.length <= 2 && line.length < 240 && (OFFER.test(line) || (/\?$/.test(line) && /\b(you|i)\b/i.test(line)))) to--;
    else break;
  }
  // A label above the draft: a heading naming what follows, or a one-line lead-in ending in a colon.
  while (to > from) {
    const p = list[from];
    const next = first(list[from + 1]).replace(/\*\*/g, "");
    const leadIn = p.kind === "p" && p.lines.length === 1 && /:\s*$/.test(p.lines[0]) && !/^(subject|to|from|cc|bcc|re|title|headline)\s*:/i.test(p.lines[0].replace(/\*\*/g, ""));
    const label = p.kind === "h" && (LABEL.test(p.text) || /^(subject|to|hi|hello|dear)\b/i.test(next));
    if (leadIn || label) from++;
    else break;
  }
  return [from, to];
}
