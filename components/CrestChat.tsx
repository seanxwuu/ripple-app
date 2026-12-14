"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api, fmtStamp, keep, use24h, useKept, useLoad, type ChatDone } from "@/components/client";
import { Thinking } from "@/components/Mark";
import { currentLanguage } from "@/components/Translator";
import { ask as sure } from "@/components/ask";
import { parts, plain, starts, useful } from "@/lib/answer-parts";

type Turn = { role: "user" | "assistant"; content: string; /** The run that wrote this answer, while it is still being typed out. */ run?: string; /** Added while Crest was working on the message before it. */ steer?: boolean; shown?: string; files?: string[]; pictures?: number; images?: { type: string; data: string }[]; actions?: { summary: string; href?: string }[]; confirms?: Ask[] };
// Something Crest wants to delete, send or publish: it waits for the person to press the button.
type Ask = { id: string; summary: string; detail: string; state?: "done" | "declined" | "failed"; note?: string };
const askNote = (c: Ask) => `[Confirmation "${c.summary}": ${c.state === "done" ? "the person approved it and it is done" : c.state === "declined" ? "the person declined it; it was not done" : c.state === "failed" ? `the person approved it but it failed: ${c.note ?? ""}` : "still waiting for the person to press the button"}]`;
// Something waiting to go with the next message. A list is uploaded as a dataset on send;
// an image is shown to the model; text and saved web pages are read into the message.
type Attachment = { id: string; name: string; kind: "list" | "image" | "text"; text?: string; image?: { type: string; data: string } };

const MAX_FILES = 6;
const TEXT_LIMIT = 40_000;
export const readText = (file: File) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsText(file); });

// Shrinks a picture to at most 1600px and re-encodes it, so a phone photo doesn't become a 10 MB request.
export async function readImage(file: File) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const type = file.type === "image/png" && file.size < 1_500_000 ? "image/png" : "image/jpeg";
  return { type, data: canvas.toDataURL(type, 0.85).split(",")[1] };
}

async function toAttachment(file: File): Promise<Attachment> {
  const id = `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`;
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  if (file.type.startsWith("image/") && file.type !== "image/svg+xml") {
    try { return { id, name: file.name || "pasted image", kind: "image", image: await readImage(file) }; }
    catch { throw new Error(`${file.name}: this browser can't open that kind of picture. Save it as a JPG or PNG and attach that.`); }
  }
  if (ext === "html" || ext === "htm" || file.type === "text/html") {
    // A saved web page: keep the words, drop the markup.
    const doc = new DOMParser().parseFromString(await readText(file), "text/html");
    doc.querySelectorAll("script, style, noscript, svg").forEach((n) => n.remove());
    doc.querySelectorAll("p, div, li, h1, h2, h3, h4, tr, br, section").forEach((n) => n.append("\n"));
    return { id, name: file.name, kind: "text", text: (doc.body?.textContent || "").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim() };
  }
  if (file.type.startsWith("text/") || ["txt", "md", "json", "tsv", "xml", "yaml", "yml"].includes(ext)) return { id, name: file.name, kind: "text", text: await readText(file) };
  // Everything else (PDF, Word, PowerPoint, Excel, zip, SQL, code, anything): the server pulls the words out.
  if (file.size > 20_000_000) throw new Error(`${file.name}: it is over 20 MB. Split it, or attach the part that matters.`);
  try {
    const out = await api("document-text", { body: { name: file.name, file: { data: await readBytes(file) } } });
    return { id, name: file.name, kind: "text", text: String(out.text) };
  } catch (e) { throw new Error(`${file.name}: ${(e as Error).message}`); }
}
const readBytes = (file: File) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(",")[1] ?? ""); r.onerror = () => reject(r.error); r.readAsDataURL(file); });

// Talking with Crest uses the speech built into the browser: it hears through the microphone and reads the answer aloud.
const hearing = () => (typeof window === "undefined" ? null : (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition ?? null);
const VOICE_LANG: Record<string, string> = { en: "en-US", es: "es-ES", fr: "fr-FR", de: "de-DE", pt: "pt-BR", it: "it-IT", nl: "nl-NL", ja: "ja-JP", ko: "ko-KR", "zh-Hans": "zh-CN", "zh-Hant": "zh-TW", hi: "hi-IN", ar: "ar-SA" };
const voiceLang = () => { const l = currentLanguage(); return VOICE_LANG[l] ?? l; };
/** What is said aloud: the words without the formatting marks, links as their label, and not more than about a minute of it. */
export const sayable = (text: string) => {
  const plain = text.replace(/```[\s\S]*?```/g, " ").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/https?:\/\/\S+/g, "").replace(/^\s*#{1,4}\s+/gm, "").replace(/^\s*[-*•]\s+/gm, "").replace(/[*_`]/g, "").replace(/\s+\n/g, "\n").trim();
  const parts = plain.split(/(?<=[.!?。！？])\s+|\n+/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  let used = 0;
  for (const p of parts) { if (used + p.length > 900 && out.length) { out.push("There is more on screen."); break; } out.push(p); used += p.length; }
  return out;
};

/** A recording as a small WAV file (16 kHz, one channel), which every speech service reads. */
async function toWav(blob: Blob): Promise<string> {
  const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
  const ctx = new Ctx();
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  ctx.close();
  const rate = 16000;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const src = off.createBufferSource();
  src.buffer = decoded; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const bytes = new Uint8Array(44 + pcm.length * 2);
  const view = new DataView(bytes.buffer);
  const put = (at: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  put(0, "RIFF"); view.setUint32(4, 36 + pcm.length * 2, true); put(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, "data"); view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

// How patient the microphone is. People think while they talk, so it waits a good while for the first word,
// lets them pause mid-thought, and only then takes the turn as finished. "Done" sends at once.
const WAIT_TO_START = 25_000;
const PAUSE_ENDS = 12_000;
const LONGEST_TURN = 120_000;

const STARTERS = ["Make a 10 second video about our newest product and draft the post", "When is the best time to post this week?", "Which posts did best, and why?", "What comments are waiting for an answer?"];

// Short asks that take turns as the hint in the message box. Tab drops the one showing into the box.
const HINTS = ["Make a video about…", "Add music to my latest video", "Write captions for every platform", "Schedule it for the best time", "How did last week's posts do?", "Answer the new comments", "What should I post next?", "What's connected?"];
const PAGE = 8;
type Past = { id: string; title: string; updatedAt: string; turns: number; last: string };

export type ChatAction = { summary: string; href?: string };

/**
 * The Crest chat. The Crest tab shows it full height with its history;
 * other tabs can embed a compact one with their own hints and a context that
 * tells Crest which tab the person is on.
 */
/** How far each answer has been typed out on screen, by run, so it carries on from there after a tab change. */
const progress = new Map<string, number>();
/** Queued messages the server could not take because the run had just ended, by chat: they stay in the queue here. */
const refused = new Map<string, string[]>();
const resuming = new Set<string>();

const inline = (text: string, key: string): React.ReactNode[] =>
  text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g).map((part, i) => {
    if (/^\*\*.+\*\*$/.test(part)) return <strong key={key + i}>{part.slice(2, -2)}</strong>;
    if (/^`.+`$/.test(part)) return <code key={key + i}>{part.slice(1, -1)}</code>;
    const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
    if (link) return <a key={key + i} href={link[2]} target="_blank" rel="noreferrer">{link[1]}</a>;
    return part;
  });

/** Crest answers in light Markdown: headings, bold, bullets and numbered lists. This shows it as formatted text. */
function Formatted({ text }: { text: string }) {
  const list = parts(text);
  const at = starts(list);
  return (
    <div className="formatted">
      {list.map((p, n) =>
        p.kind === "h" ? <h4 key={n} data-part={n}>{inline(p.text, `h${n}-`)}</h4>
        : p.kind === "hr" ? <hr key={n} data-part={n} />
        : p.kind === "p" ? <p key={n} data-part={n}>{p.lines.flatMap((l, i) => [...(i ? [<br key={`b${i}`} />] : []), ...inline(l, `p${n}-${i}-`)])}</p>
        : p.kind === "ol" ? <ol key={n} data-part={n} start={at[n]}>{p.items.map((it, i) => <li key={i}>{inline(it, `l${n}-${i}-`)}</li>)}</ol>
        : <ul key={n} data-part={n}>{p.items.map((it, i) => <li key={i}>{inline(it, `l${n}-${i}-`)}</li>)}</ul>)}
    </div>
  );
}

/** An answer typed out as it arrives: quickly, and quicker the further behind it is. */
function Streamed({ id, text, onGrow, after }: { id: string; text: string; onGrow?: () => void; after?: React.ReactNode }) {
  const [n, setN] = useState(() => Math.min(progress.get(id) ?? 0, text.length));
  useEffect(() => {
    if (n > text.length) { progress.set(id, text.length); setN(text.length); return; }
    if (n === text.length) { progress.set(id, n); return; }
    const frame = requestAnimationFrame(() => {
      const to = Math.min(text.length, n + Math.max(2, Math.ceil((text.length - n) / 14)));
      progress.set(id, to);
      setN(to);
    });
    return () => cancelAnimationFrame(frame);
  }, [n, text, id]);
  useEffect(() => { onGrow?.(); }, [n]); // eslint-disable-line react-hooks/exhaustive-deps
  return <><Formatted text={text.slice(0, n)} />{n >= text.length && after}</>;
}

/**
 * "Copy" takes the part of an answer meant to be used (the draft, without the label, notes and closing question)
 * and shows which part by selecting it for a moment. "Copy all" takes the whole answer.
 */
function CopyButtons({ text }: { text: string }) {
  const [done, setDone] = useState<"" | "part" | "all">("");
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const list = parts(text);
  const [from, to] = useful(list);
  const whole = from === 0 && to === list.length - 1;
  const copy = async (all: boolean) => {
    const a = all ? 0 : from, b = all ? list.length - 1 : to;
    const root = box.current?.parentElement?.querySelector(".formatted");
    const first = root?.querySelector(`[data-part="${a}"]`), last = root?.querySelector(`[data-part="${b}"]`);
    const words = plain(list.slice(a, b + 1));
    let html = "";
    const selection = window.getSelection();
    if (first && last && selection) {
      const range = document.createRange();
      range.setStartBefore(first); range.setEndAfter(last);
      const holder = document.createElement("div"); holder.appendChild(range.cloneContents()); html = holder.innerHTML;
      selection.removeAllRanges(); selection.addRange(range);
    }
    try {
      if (html && typeof ClipboardItem !== "undefined" && navigator.clipboard.write) await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([words], { type: "text/plain" }), "text/html": new Blob([html], { type: "text/html" }) })]);
      else await navigator.clipboard.writeText(words);
    } catch {
      try { await navigator.clipboard.writeText(words); } catch { document.execCommand("copy"); }
    }
    setDone(all ? "all" : "part");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { window.getSelection()?.removeAllRanges(); setDone(""); }, 1600);
  };
  if (!list.length) return null;
  return (
    <div className="copy-row" ref={box}>
      {!whole && <button type="button" className="btn sm" onClick={() => copy(false)} title="Copies just the part meant to be used: the draft itself, without the notes around it.">{done === "part" ? "Copied" : "Copy"}</button>}
      <button type="button" className="btn sm" onClick={() => copy(true)} title="Copies the whole answer.">{done === "all" ? "Copied" : whole ? "Copy" : "Copy all"}</button>
    </div>
  );
}

export default function CrestChat({ title = "Crest", sub = "Ask for a video, a post, a schedule or an answer. Crest makes it with your connected tools and gets it ready to go out.", hints = HINTS, starters = STARTERS, compact = false, context = "", onActions, side, material }: { title?: string; sub?: string; hints?: string[]; starters?: string[]; compact?: boolean; context?: string; onActions?: (actions: ChatAction[]) => void; /** What sits beside the chat on the Crest tab. It is laid out to end on the same line as the chat. */ side?: React.ReactNode; /** What the person has in front of them on this tab (for example the signals they picked). It goes along with their next message, once, and again only when it changes. */ material?: { label: string; text: string } | null }) {
  const [status] = useLoad<any>("status", null);
  const room = `chat:${compact ? context || "compact" : "main"}`;
  const [turns, setTurns] = useKept<Turn[]>(`${room}:turns`, []);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useKept(`${room}:busy`, false);
  // Follow-ups typed while Crest is still working. They go out one at a time, in order, as each answer lands.
  const [queue, setQueue] = useKept<string[]>(`${room}:queue`, []);
  // After Stop or an error the queue waits, so nothing more is sent until the person says so.
  const [held, setHeld] = useKept(`${room}:held`, false);
  // Added to the answer in progress: shown under the question until the answer lands.
  const [steers, setSteers] = useKept<string[]>(`${room}:steers`, []);
  const [run, setRun] = useKept(`${room}:run`, "");
  // The answer so far, as the server reports it while it is written.
  const [partial, setPartial] = useKept(`${room}:partial`, "");
  const log = useRef<HTMLDivElement>(null);
  // Whether this chat is on screen: an answer that lands after the person has moved to another tab is announced there.
  const onScreen = useRef(true);
  useEffect(() => { onScreen.current = true; keep<ChatDone>("crest:done", (d) => (d && d.href === window.location.pathname ? null : d)); return () => { onScreen.current = false; }; }, []);
  const picker = useRef<HTMLInputElement>(null);
  const [attached, setAttached] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [h24] = use24h();
  // Voice: "listening" while the microphone is open, "speaking" while the answer is read aloud. It keeps going back and forth until the person stops it.
  const [voice, setVoice] = useState<"" | "listening" | "thinking" | "speaking">("");
  const [canHear, setCanHear] = useState(false);
  const voiceOn = useRef(false);
  const ear = useRef<any>(null);
  const sendRef = useRef<(text: string, spoken?: boolean, behind?: string[]) => void>(() => {});
  // The natural voice comes from the server when a Gemini key is connected; otherwise the browser's own voice speaks.
  const [natural, setNatural] = useState<{ natural: boolean; voices: string[] }>({ natural: false, voices: [] });
  const [voiceName, setVoiceName] = useState("");
  const player = useRef<HTMLAudioElement | null>(null);
  // Some browsers have no speech recognition of their own, or theirs is switched off. Then Ripple records and has Gemini write it down.
  const byRecording = useRef(false);
  const stopRecording = useRef<(() => void) | null>(null);
  // "Done": take what was said so far as the whole turn, without waiting for the pause.
  const finishNow = useRef<(() => void) | null>(null);
  // Whether this browser's own recognition has given words at least once.
  const worked = useRef(false);
  // A line under the chat saying what the voice is doing, or why it stopped.
  const [voiceNote, setVoiceNote] = useState("");
  useEffect(() => {
    setCanHear(Boolean(hearing()));
    try { setVoiceName(localStorage.getItem("ripple-voice") ?? ""); } catch {}
    api("voice").then((v) => { setNatural(v); if (v.natural && navigator.mediaDevices && typeof MediaRecorder !== "undefined") { setCanHear(true); let kept = ""; try { kept = localStorage.getItem("ripple-hear") ?? ""; } catch {} if (!hearing() || kept === "record") byRecording.current = true; } }).catch(() => {});
  }, []);
  const pickVoice = (name: string) => { setVoiceName(name); try { localStorage.setItem("ripple-voice", name); } catch {} };
  const [hint, setHint] = useState(0);
  // Once a conversation is going, the box suggests follow-ups to the last answer instead of the general starters.
  const [followups, setFollowups] = useKept<string[]>(`${room}:next`, []);
  const asks = turns.length || busy ? followups : hints;
  const ask = asks.length ? asks[hint % asks.length] : "";
  const [sentMaterial, setSentMaterial] = useKept(`${room}:material`, "");
  const fresh = material && material.text && material.text !== sentMaterial ? material : null;
  const [chatId, setChatId] = useKept<string | undefined>(`${room}:id`, undefined);
  const [past, setPast] = useState<{ items: Past[]; total: number }>({ items: [], total: 0 });
  const [loadingPast, setLoadingPast] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const pastList = useRef<HTMLDivElement>(null);

  // The hint changes every few seconds while the box is empty.
  useEffect(() => {
    if (draft) return;
    const timer = setInterval(() => setHint((n) => n + 1), 3600);
    return () => clearInterval(timer);
  }, [draft]);

  const loadPast = async (offset: number) => {
    setLoadingPast(true);
    try {
      const out = await api(`conversations?offset=${offset}&limit=${PAGE}`);
      setPast((current) => ({ total: out.total, items: offset ? [...current.items, ...out.items.filter((i: Past) => !current.items.some((c) => c.id === i.id))] : out.items }));
    } catch {}
    setLoadingPast(false);
  };
  useEffect(() => { if (!compact) loadPast(0); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const morePast = past.items.length < past.total;
  const onPastScroll = () => {
    const el = pastList.current;
    if (!el) return;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAtEnd(left < 8);
    if (left < 60 && morePast && !loadingPast) loadPast(past.items.length);
  };
  useEffect(() => { onPastScroll(); }, [past.items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const remember = async (all: Turn[], id: string | undefined): Promise<string | undefined> => {
    try {
      const out = await api("conversations", { body: { id, turns: all.map(({ role, content, shown, files, images, pictures, actions, confirms, steer }) => ({ role, content, shown, files, ...(steer ? { steer } : {}), pictures: images?.length || pictures, actions, confirms })) } });
      setChatId(out.id);
      if (!compact) loadPast(0);
      return out.id;
    } catch { return id; }
  };
  const openPast = async (id: string) => {
    if (busy) return;
    try {
      const out = await api(`conversations/${id}`);
      setTurns(out.turns);
      setFollowups([]);
      setChatId(out.id);
      setDraft("");
    } catch {
      loadPast(0);
    }
  };
  const forget = async (id: string) => {
    if (!(await sure("Delete this conversation?"))) return;
    await api(`conversations/${id}`, { method: "DELETE" }).catch(() => {});
    if (id === chatId) { setTurns([]); setChatId(undefined); }
    loadPast(0);
  };
  const newChat = () => { if (!busy) { setSentMaterial(""); setFollowups([]); setTurns([]); setChatId(undefined); setDraft(""); setQueue([]); setHeld(false); } };

  // The person answers what Crest asked to delete, send or publish.
  const [answering, setAnswering] = useState("");
  const answer = async (turn: number, ask: Ask, accept: boolean) => {
    if (answering) return;
    setAnswering(ask.id);
    let state: Ask["state"] = accept ? "done" : "declined", note = "";
    try { await api(`chat-confirm/${ask.id}`, { body: { accept } }); } catch (e) { state = "failed"; note = (e as Error).message; }
    const next = turns.map((t, i) => (i === turn ? { ...t, confirms: t.confirms?.map((c) => (c.id === ask.id ? { ...c, state, note } : c)) } : t));
    setTurns(next);
    remember(next, chatId);
    setAnswering("");
    if (state === "done") onActions?.([{ summary: ask.summary }]);
  };

  const stop = () => { if (run) api(`chat-runs/${run}/stop`, { body: {} }).catch(() => {}); };
  // Edit the last question: it and the answer after it come out, and its text goes back in the box.
  const lastAsk = busy ? -1 : turns.map((t) => (t.steer ? "" : t.role)).lastIndexOf("user");
  const editLast = () => {
    const turn = turns[lastAsk];
    if (!turn) return;
    setTurns(turns.slice(0, lastAsk));
    setDraft(turn.shown ?? turn.content);
  };

  const addFiles = async (files: File[]) => {
    setAttachError("");
    const room = MAX_FILES - attached.length;
    if (files.length > room) setAttachError(`Up to ${MAX_FILES} files per message.`);
    const added: Attachment[] = [];
    for (const file of files.slice(0, Math.max(room, 0))) {
      try {
        const next = await toAttachment(file);
        if (next.kind === "image" && [...attached, ...added].filter((a) => a.kind === "image").length >= 4) throw new Error("Up to 4 images per message.");
        added.push(next);
      } catch (err) {
        setAttachError((err as Error).message);
      }
    }
    if (added.length) setAttached((current) => [...current, ...added]);
  };

  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [turns, busy]);
  // While an answer is typed out the view follows it, unless the person has scrolled up to read.
  const grow = () => { const el = log.current; if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTo({ top: el.scrollHeight }); };

  const hush = () => {
    try { window.speechSynthesis?.cancel(); } catch {}
    if (player.current) { player.current.onended = player.current.onerror = null; player.current.pause(); player.current = null; }
  };
  const stopVoice = () => {
    voiceOn.current = false;
    try { ear.current?.abort(); } catch {}
    ear.current = null;
    stopRecording.current?.();
    hush();
    setVoice("");
  };
  // Records until the person stops talking, then sends the recording to be written down.
  const record = async () => {
    if (!voiceOn.current) return;
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) {
      setAttachError((e as Error).name === "NotFoundError" ? "No microphone was found on this device." : "The microphone is blocked for this site. Allow it in the browser's site settings, reload the page, then press the microphone again.");
      stopVoice();
      return;
    }
    if (!voiceOn.current) { stream.getTracks().forEach((t) => t.stop()); return; }
    const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
    const ctx = new Ctx();
    const meter = ctx.createAnalyser();
    meter.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(meter);
    const level = new Uint8Array(meter.fftSize);
    const rec = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    let spoke = 0, quiet = 0, ticks = 0, dropped = false, floor = 0;
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const timer = setInterval(() => {
      meter.getByteTimeDomainData(level);
      let sum = 0;
      for (const v of level) sum += (v - 128) * (v - 128);
      const now = Math.sqrt(sum / level.length);
      ticks++;
      // The first moments set what "quiet" is for this microphone and room, so a soft voice still counts.
      if (ticks <= 3) { floor = Math.max(floor, now); return; }
      const loud = now > Math.max(1.6, floor * 2.2);
      if (loud) { spoke++; quiet = 0; } else quiet++;
      // Done talking (a pause after some words), nothing said for a while, or the longest a turn may be.
      if ((spoke >= 3 && quiet >= PAUSE_ENDS / 100) || (spoke < 3 && ticks >= WAIT_TO_START / 100) || ticks >= LONGEST_TURN / 100) rec.stop();
    }, 100);
    const end = () => { clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); ctx.close().catch(() => {}); stopRecording.current = null; };
    stopRecording.current = () => { dropped = true; try { rec.stop(); } catch {} end(); };
    finishNow.current = () => { spoke = Math.max(spoke, 3); try { rec.stop(); } catch {} };
    rec.onstop = async () => {
      end();
      if (dropped || !voiceOn.current) return;
      if (spoke < 3) { stopVoice(); setVoiceNote("I didn't hear anything, so the microphone closed. Press it and speak when it turns red."); return; }
      setVoice("thinking");
      try {
        const out = await api("hear", { body: { audio: await toWav(new Blob(chunks, { type: rec.mimeType })), type: "audio/wav", lang: voiceLang() } });
        if (!voiceOn.current) return;
        const said = String(out.text ?? "").trim();
        if (!said) { stopVoice(); setVoiceNote(out.none ? "Writing down speech needs the Gemini key under Connections." : "I couldn't make out any words in that. Press the microphone and try again, a little closer to it."); return; }
        setDraft(said);
        sendRef.current(said, true);
      } catch (e) { setAttachError(`Could not make out what was said: ${(e as Error).message}`); stopVoice(); }
    };
    setVoice("listening");
    rec.start();
  };
  const listen = (since = Date.now()) => {
    const Ear = hearing();
    if (!voiceOn.current) return;
    if (byRecording.current || !Ear) { record(); return; }
    const canRecord = natural.natural && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined";
    let swap = false;
    const rec = new Ear();
    ear.current = rec;
    rec.lang = voiceLang();
    rec.interimResults = true;
    rec.continuous = true;
    let heard = "";
    // The browser would end the turn at the first short pause; here the turn ends after a longer one.
    let pause: ReturnType<typeof setTimeout> | undefined;
    const longest = setTimeout(() => { try { rec.stop(); } catch {} }, LONGEST_TURN);
    finishNow.current = () => { try { rec.stop(); } catch {} };
    rec.onresult = (e: any) => {
      let text = "";
      for (const r of e.results) text += r[0].transcript;
      heard = text.trim();
      setDraft(heard);
      clearTimeout(pause);
      pause = setTimeout(() => { try { rec.stop(); } catch {} }, PAUSE_ENDS);
    };
    rec.onerror = (e: any) => {
      // This browser's own speech recognition does not work here: record instead, from now on.
      if (canRecord && ["service-not-allowed", "network", "language-not-supported", "not-allowed"].includes(e.error)) { swap = true; byRecording.current = true; try { localStorage.setItem("ripple-hear", "record"); } catch {} return; }
      if (e.error === "not-allowed" || e.error === "service-not-allowed") setAttachError("The microphone is blocked for this site. Allow it in the browser's site settings, reload the page, then press the microphone again.");
      else if (e.error === "audio-capture") setAttachError("No microphone was found on this device.");
      else if (e.error === "network") setAttachError("The browser's speech service could not be reached. Check the connection and press the microphone again.");
      if (e.error !== "no-speech" && e.error !== "aborted") heard = "";
    };
    rec.onend = () => {
      clearTimeout(pause); clearTimeout(longest);
      if (ear.current !== rec) return;
      ear.current = null;
      if (!voiceOn.current) return;
      if (swap) { record(); return; }
      // This browser's recognition gave no words. Some browsers have it but it never answers: record instead, now and from here on.
      if (!heard && canRecord && !worked.current) { byRecording.current = true; try { localStorage.setItem("ripple-hear", "record"); } catch {} setVoiceNote("This browser didn't turn that into words, so Ripple is listening its own way now. Say it again."); record(); return; }
      // Nothing said: the conversation ends there instead of leaving the microphone open.
      // The browser gives up after a few quiet seconds; keep the microphone open until the full wait has passed.
      if (!heard && Date.now() - since < WAIT_TO_START) { listen(since); return; }
      if (!heard) { stopVoice(); setVoiceNote(worked.current ? "I didn't hear anything, so the microphone closed." : "This browser didn't turn anything you said into words. Some browsers can't. Connect a Gemini key under Connections (you can keep your current model) and Ripple will listen its own way, in any browser."); return; }
      worked.current = true;
      setVoice("thinking");
      sendRef.current(heard, true);
    };
    setVoice("listening");
    try { rec.start(); } catch { stopVoice(); }
  };
  const speak = async (text: string) => {
    const parts = sayable(text);
    if (natural.natural && parts.length) {
      try {
        const out = await api("say", { body: { text: parts.join(" "), voice: voiceName } });
        if (!voiceOn.current) return;
        if (out.audio) {
          const sound = new Audio(`data:${out.type};base64,${out.audio}`);
          player.current = sound;
          sound.onended = sound.onerror = () => { if (player.current === sound) player.current = null; if (voiceOn.current) listen(); };
          setVoice("speaking");
          await sound.play();
          return;
        }
      } catch { if (!voiceOn.current) return; player.current = null; }
    }
    // No natural voice, or it failed this time: the browser reads it instead.
    const synth = typeof window !== "undefined" ? window.speechSynthesis : null;
    if (!synth || !parts.length) { if (voiceOn.current) listen(); return; }
    setVoice("speaking");
    const lang = voiceLang();
    const pick = synth.getVoices().find((v) => v.lang === lang) ?? synth.getVoices().find((v) => v.lang.slice(0, 2) === lang.slice(0, 2));
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = lang;
      if (pick) u.voice = pick;
      if (i === parts.length - 1) u.onend = u.onerror = () => { if (voiceOn.current) listen(); };
      synth.speak(u);
    });
  };
  const toggleVoice = () => {
    if (voiceOn.current) { stopVoice(); return; }
    if (busy) return;
    setAttachError("");
    setVoiceNote("");
    hush();
    voiceOn.current = true;
    listen();
  };
  useEffect(() => () => { voiceOn.current = false; stopRecording.current?.(); try { ear.current?.abort(); } catch {} try { window.speechSynthesis?.cancel(); } catch {} player.current?.pause(); }, []);

  /**
   * Looks in on a run until it ends. The work itself is on the server, so this carries on after the person moves to
   * another tab of the app, and a closed browser tab loses nothing: the answer is saved and waiting on return.
   */
  const follow = async (id: string, shownTurns: Turn[], opts: { spoken?: boolean; page: string; asked: string }) => {
    let current = id, list = shownTurns, spoken = Boolean(opts.spoken), asked = opts.asked, misses = 0;
    for (;;) {
      await new Promise((r) => setTimeout(r, 400));
      let out: any;
      try { out = await api(`chat-runs/${current}`); misses = 0; } catch { if (++misses < 25) continue; out = { status: "gone" }; }
      if (out.status === "running") {
        setPartial(out.partial ?? "");
        const server: string[] = out.queue ?? [];
        setQueue((q) => (q.length === server.length && q.every((t, i) => t === server[i]) ? q : server));
        continue;
      }
      setSteers([]);
      const left: string[] = [...(out.queue ?? []), ...(refused.get(room) ?? [])];
      refused.delete(room);
      if (out.status === "done" || out.status === "failed") {
        const r = out.result ?? { reply: "(no reply)" };
        const done: Turn[] = [...list, ...((r.steered ?? []) as string[]).map((t): Turn => ({ role: "user", content: t, steer: true })), { role: "assistant", content: r.reply, actions: r.actions, run: current, ...(r.confirms?.length ? { confirms: r.confirms } : {}) }];
        // Watched as it lands: it is typed out. Landed while away: it is simply there.
        if (onScreen.current && !document.hidden && !progress.has(current)) progress.set(current, 0);
        setFollowups(r.followups ?? []);
        setTurns(done);
        setPartial("");
        if (r.actions?.length) onActions?.(r.actions);
        const first = String(r.reply ?? "").replace(/[#*`]/g, "").split("\n").find((l) => l.trim())?.trim().slice(0, 140) ?? "";
        if (!onScreen.current) keep<ChatDone>("crest:done", { text: first, href: opts.page, at: Date.now() });
        try { if (document.hidden && typeof Notification !== "undefined" && Notification.permission === "granted") { const note = new Notification("Crest finished", { body: first, tag: "crest-done" }); note.onclick = () => { window.focus(); note.close(); }; } } catch {}
        if (spoken && voiceOn.current) speak(r.confirms?.length ? `${r.reply} I need you to press Confirm on screen for that.` : r.reply);
        if (out.next) {
          // The server has already sent the next queued message.
          list = [...done, { role: "user", content: out.next.text, shown: out.next.text }];
          setTurns(list);
          setQueue(out.queue ?? []);
          current = out.next.run; asked = out.next.text; spoken = false;
          setRun(current);
          continue;
        }
        setQueue(left);
        if (out.status === "failed") setHeld(true);
      } else if (out.status === "stopped") {
        // Stopped by the person: the question comes back out and goes in the box to edit.
        if (spoken) stopVoice();
        setPartial("");
        setTurns(list.slice(0, -1));
        setDraft((d) => d || asked);
        setQueue(left);
        setHeld(true);
      } else {
        setPartial("");
        setTurns([...list, { role: "assistant", content: "Crest was restarted before it finished this one. Send it again." }]);
        setQueue(left);
        setHeld(true);
      }
      break;
    }
    setRun("");
    setBusy(false);
    if (!compact) loadPast(0);
  };

  // `behind` is what waits in the queue after this message: the server sends those itself as each answer lands.
  const send = async (text: string, spoken = false, behind: string[] = []): Promise<void> => {
    if ((!text.trim() && !attached.length) || busy) return;
    const files = attached;
    if (spoken) setVoiceNote("");
    setBusy(true);
    setFollowups([]);
    setAttachError("");
    const notes: string[] = [];
    for (const file of files.filter((f) => f.kind === "text")) {
      const body = file.text ?? "";
      notes.push(`[Attached file "${file.name}"${body.length > TEXT_LIMIT ? `, first ${TEXT_LIMIT.toLocaleString()} characters` : ""}]\n${body.slice(0, TEXT_LIMIT)}`);
    }
    if (fresh) { notes.push(`[${fresh.label}, as shown on the page the person is on]\n${fresh.text}`); setSentMaterial(fresh.text); }
    const images = files.flatMap((f) => (f.image ? [f.image] : []));
    const shown = text.trim();
    const content = [shown || (notes.length || images.length ? "Take a look at what I attached." : ""), ...notes].filter(Boolean).join("\n\n");
    const next: Turn[] = [...turns, { role: "user", content, shown, files: files.map((f) => f.name), images }];
    setTurns(next);
    setDraft("");
    setAttached([]);
    setSteers([]);
    setPartial("");
    setQueue(behind);
    const page = window.location.pathname;
    // Asked once, on a click, so an answer can be announced when the browser is on another tab or window.
    try { if (typeof Notification !== "undefined" && Notification.permission === "default") Notification.requestPermission(); } catch {}
    try {
      const started = await api("chat-runs", { body: {
        room, context, lang: currentLanguage(), ...(spoken ? { voice: true } : {}), queue: behind, conversation: chatId,
        shown: next.map(({ role, content, shown, files, images, pictures, actions, confirms, steer }) => ({ role, content, shown, files, ...(steer ? { steer } : {}), pictures: images?.length || pictures, actions, confirms })),
        messages: next.map(({ role, content, images, confirms }, n) => ({ role, content: confirms?.length ? `${content}\n\n${confirms.map(askNote).join("\n")}` : content, ...(n === next.length - 1 && images?.length ? { images } : {}) })),
      } });
      setChatId(started.conversation);
      setRun(started.run);
      follow(started.run, next, { spoken, page, asked: shown });
    } catch (e) {
      if (spoken) stopVoice();
      setTurns([...next, { role: "assistant", content: (e as Error).message }]);
      setHeld(true);
      setBusy(false);
    }
  };

  useEffect(() => { sendRef.current = send; });

  // Opened fresh (a new browser tab, or after a reload): pick up a run still going for this chat, or show the
  // answer that landed while nobody was looking.
  useEffect(() => {
    if (busy || turns.length || resuming.has(room)) return;
    resuming.add(room);
    (async () => {
      try {
        const out = await api(`chat-runs?room=${encodeURIComponent(room)}`);
        if (out.run) {
          const shown = out.shown as Turn[];
          setTurns(shown);
          setChatId(out.conversation);
          setQueue(out.queue ?? []);
          setRun(out.run);
          setBusy(true);
          follow(out.run, shown, { page: window.location.pathname, asked: shown.at(-1)?.shown ?? shown.at(-1)?.content ?? "" });
        } else if (out.finished) {
          const saved = await api(`conversations/${out.finished}`);
          setTurns(saved.turns);
          setChatId(saved.id);
        }
      } catch {} finally { resuming.delete(room); }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Typed while Crest works: it waits in the queue instead of being lost.
  const submit = () => {
    if (!busy) { setHeld(false); send(draft, false, queue); return; }
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    queueOp("add", text);
  };
  // While Crest works the queue lives on the server, which sends from it; otherwise it lives here.
  const queueOp = async (op: "add" | "first" | "remove" | "clear", text = "", index = -1) => {
    setQueue((q) => (op === "add" ? [...q, text].slice(0, 20) : op === "first" ? [text, ...q] : op === "remove" ? q.filter((_, k) => k !== index) : []));
    if (!busy) return;
    try {
      const out = await api("chat-queue", { body: { room, op, text, index } });
      if (out.ok) setQueue(out.queue);
      else if (op === "add" || op === "first") refused.set(room, [...(refused.get(room) ?? []), text]);
    } catch {}
  };
  // Steer: the words reach the answer Crest is working on now. If it has just finished, they go next instead.
  const steerNow = async (text: string, from = -1) => {
    const words = text.trim();
    if (!words || !busy) return;
    if (from >= 0) await queueOp("remove", words, from); else setDraft("");
    let ok = false;
    try { ok = Boolean(run) && (await api(`chat-runs/${run}/steer`, { body: { text: words } })).ok; } catch {}
    if (ok) setSteers((list) => [...list, words]);
    else queueOp("first", words);
  };
  // Something Crest asked to confirm has to be answered before the next queued message goes.
  const awaiting = turns.some((t) => t.confirms?.some((c) => !c.state));
  useEffect(() => {
    if (busy || held || awaiting || voice || answering || !queue.length) return;
    const [first, ...rest] = queue;
    sendRef.current(first, false, rest);
  }, [busy, held, awaiting, voice, answering, queue]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={compact ? "chat-cell compact" : "crest-grid"}>
      {/* The chat fills its cell, so it always ends level with what is beside it. */}
      <div className={compact ? "chat-fill" : "chat-cell"}>
      <section
        className={`card chat ${compact ? "chat-compact" : ""} ${dragging ? "dropping" : ""}`}
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
        onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles([...e.dataTransfer.files]); }}
      >
        {dragging && <div className="drop-hint">Drop to attach: images, documents, text files or saved web pages</div>}
        <div className="card-head">
          <div>
            {compact ? <h2>{title}</h2> : <h1>{title}</h1>}
            <p className={compact ? "small muted" : "sub"}>{sub}</p>
          </div>
          <div className="row" style={{ flex: "none" }}>
            {turns.length > 0 && <button type="button" className="btn sm" onClick={newChat} disabled={busy}>New chat</button>}
            {status && <span className={`tag ${status.llm ? "good" : "warn"}`}>{status.llm ? [status.brain, status.model].filter(Boolean).join(" · ") : "No model connected · limited"}</span>}
          </div>
        </div>
        <div className="chat-log" ref={log}>
          {turns.length === 0 && (
            <div className="empty">
              <p style={{ marginBottom: 12 }}>Try one of these:</p>
              <div className="chips" style={{ justifyContent: "center" }}>
                {starters.map((s) => <button key={s} className="chip" onClick={() => send(s)}>{s}</button>)}
              </div>
            </div>
          )}
          {turns.map((t, i) => (
            <div key={i} className={`bubble ${t.role} ${t.steer ? "steer" : ""}`}>
              {t.steer && <span className="steer-tag">Steered</span>}
              {t.role === "user" ? (t.shown !== undefined ? t.shown || "Sent attachments" : t.content) : t.run && (progress.get(t.run) ?? Infinity) < t.content.length ? <Streamed id={t.run} text={t.content} onGrow={grow} after={<CopyButtons text={t.content} />} /> : <><Formatted text={t.content} />{t.content.trim() && <CopyButtons text={t.content} />}</>}
              {i === lastAsk && <button type="button" className="bubble-edit" onClick={editLast} title="Take this back to change it. The answer below it is removed.">Edit</button>}
              {!t.images?.length && t.pictures ? <div className="small" style={{ marginTop: 6, opacity: 0.8 }}>{t.pictures} picture{t.pictures > 1 ? "s" : ""} attached (not kept)</div> : null}
              {t.files && t.files.length > 0 && <div className="chips" style={{ marginTop: 8 }}>{t.files.map((f, j) => <span key={j} className="file-chip sent">{f}</span>)}</div>}
              {t.confirms?.map((c) => (
                <div key={c.id} className={`ask-card ${c.state ?? "open"}`}>
                  <div><b>{c.summary}</b><span className="small muted">{c.detail}</span></div>
                  {!c.state ? (
                    <div className="row" style={{ flex: "none" }}>
                      <button type="button" className="btn sm primary" disabled={Boolean(answering)} onClick={() => answer(i, c, true)}>{answering === c.id ? "Working…" : "Confirm"}</button>
                      <button type="button" className="btn sm ghost" disabled={Boolean(answering)} onClick={() => answer(i, c, false)}>Cancel</button>
                    </div>
                  ) : <span className={`tag ${c.state === "done" ? "good" : c.state === "failed" ? "warn" : ""}`}>{c.state === "done" ? "Done" : c.state === "declined" ? "Cancelled" : `Failed: ${c.note}`}</span>}
                </div>
              ))}
              {t.actions && t.actions.length > 0 && (
                <div className="chips" style={{ marginTop: 8 }}>
                  {t.actions.map((a, j) => a.href?.startsWith("/api/documents/") ? <a key={j} className="btn sm" href={a.href} download>⤓ {a.summary}</a> : a.href ? <Link key={j} className="tag good" href={a.href}>{a.summary} →</Link> : <span key={j} className="tag good">{a.summary}</span>)}
                </div>
              )}
            </div>
          ))}
          {busy && steers.map((t, i) => <div key={`s${i}`} className="bubble user steer"><span className="steer-tag">Steered</span>{t}</div>)}
          {busy && (partial ? <div className="bubble assistant writing"><Streamed id={run} text={partial} onGrow={grow} /></div> : <div className="bubble assistant thinking"><Thinking>Thinking…</Thinking></div>)}
        </div>
        {attachError && <div className="note bad" style={{ marginBottom: 8 }}>{attachError}</div>}
        {(voice || voiceNote) && <div className="note info voice-note" role="status" style={{ marginBottom: 8 }}>{voice === "listening" ? (voiceNote || "Listening. Take your time: it sends about 12 seconds after you stop talking. Press Done to send right away.") : voice === "thinking" ? (busy ? "Crest is thinking…" : "Writing down what you said…") : voice === "speaking" ? "Crest is speaking. Press the microphone to stop." : voiceNote}</div>}
        <form className="chat-box" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {fresh && <div className="chips"><span className="file-chip" title="Goes along with your next message">{fresh.label}</span></div>}
          {attached.length > 0 && (
            <div className="chips">
              {attached.map((a) => (
                <span key={a.id} className="file-chip">
                  {a.kind === "image" ? "Image" : a.kind === "list" ? "List" : "File"} · {a.name}
                  <button type="button" aria-label={`Remove ${a.name}`} onClick={() => setAttached(attached.filter((x) => x.id !== a.id))}>×</button>
                </span>
              ))}
            </div>
          )}
          {queue.length > 0 && (
            <div className="queue" aria-label="Queued follow-ups">
              <div className="queue-head">
                <span className="small muted">{held ? "Queue paused" : awaiting ? "Queued · waiting for you to confirm above" : `Queued · ${queue.length === 1 ? "sends" : "send one at a time"} when Crest finishes`}</span>
                <span className="row" style={{ gap: 6 }}>
                  {held && !busy && <button type="button" className="btn sm primary" onClick={() => setHeld(false)}>Resume</button>}
                  {queue.length > 1 && <button type="button" className="btn sm" onClick={() => queueOp("clear")}>Clear</button>}
                </span>
              </div>
              {queue.map((q, n) => (
                <div key={n} className="queue-item">
                  <span className="queue-n">{n + 1}</span>
                  <span className="queue-text" title={q}>{q}</span>
                  {busy && <button type="button" className="btn sm" title="Send it into the answer Crest is working on now" onClick={() => steerNow(q, n)}>Steer</button>}
                  <button type="button" className="btn sm" title="Take it back into the box to change it" onClick={() => { queueOp("remove", q, n); setDraft((d) => (d.trim() ? `${d}\n${q}` : q)); }}>Edit</button>
                  <button type="button" className="btn sm" aria-label={`Remove queued message ${n + 1}`} onClick={() => queueOp("remove", q, n)}>×</button>
                </div>
              ))}
            </div>
          )}
          <div className="chat-row">
            <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
            <button type="button" className="attach" aria-label="Attach files" title="Attach images, documents, text files or saved web pages" onClick={() => picker.current?.click()}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M8 3v10M3 8h10" /></svg></button>
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={1}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && busy) { e.preventDefault(); steerNow(draft); }
                else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
                else if (e.key === "Tab" && !e.shiftKey && !draft && ask) { e.preventDefault(); setDraft(ask); }
              }}
              onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); addFiles(files); } }}
              placeholder={voice === "listening" ? "Listening… say what you need" : voice === "speaking" ? "Crest is speaking…" : ask ? `${ask}   ·   Tab to use` : busy ? "Crest is working… type to steer it or queue a follow-up" : "Ask a follow-up"}
              aria-label="Message Crest"
            />
            {canHear && <button type="button" className={`attach mic ${voice}`} aria-pressed={Boolean(voice)} aria-label={voice ? "Stop talking with Crest" : "Talk with Crest"} title={voice ? "Stop the voice conversation" : "Talk with Crest: say what you need and it answers aloud. Stop talking and it ends by itself."} onClick={toggleVoice}>{voice === "speaking" ? <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden><rect x="4" y="4" width="8" height="8" rx="1.5" /></svg> : <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><rect x="5.6" y="1.8" width="4.8" height="8" rx="2.4" /><path d="M3.2 7.6a4.8 4.8 0 0 0 9.6 0M8 12.4v2" /></svg>}</button>}
            {canHear && natural.natural && <select className="voice-pick" aria-label="Crest's voice" title="Crest's voice" value={natural.voices.includes(voiceName) ? voiceName : natural.voices[0] ?? ""} onChange={(e) => pickVoice(e.target.value)}>{natural.voices.map((v) => <option key={v} value={v}>{v}</option>)}</select>}
            {voice === "listening" ? <button type="button" className="btn primary" title="Send what you said now, without waiting for the pause" onClick={() => finishNow.current?.()}>Done</button> : busy ? <>{draft.trim() && <button type="button" className="btn primary" title="Goes into the answer Crest is working on now, to change its course (Ctrl or ⌘ + Enter)" onClick={() => steerNow(draft)}>Steer</button>}{draft.trim() && <button className="btn" title="Sent by itself when Crest finishes what it is doing (Enter)">Queue</button>}<button type="button" className="btn" onClick={() => { stopVoice(); stop(); }}>Stop</button></> : <button className="btn primary" disabled={!draft.trim() && !attached.length}>Send</button>}
          </div>
        </form>
      </section>
      </div>
      {!compact && side}
      {!compact && past.total > 0 && (
        <section className="card wide">
          <div className="card-head"><h2>History</h2><span className="small muted">{past.total} conversation{past.total === 1 ? "" : "s"} · only you can see these</span></div>
          <div className={`past ${atEnd && !morePast ? "" : "fade"}`} ref={pastList} onScroll={onPastScroll}>
            {past.items.map((c) => (
              <div key={c.id} className={`past-row ${c.id === chatId ? "on" : ""}`}>
                <button type="button" className="past-open" onClick={() => openPast(c.id)}>
                  <b>{c.title}</b>
                  <span>{c.last || "No reply yet"}</span>
                </button>
                <span className="small muted past-when">{fmtStamp(c.updatedAt, h24)}</span>
                <button type="button" className="past-x" aria-label={`Delete "${c.title}"`} onClick={() => forget(c.id)}>×</button>
              </div>
            ))}
            {morePast && <div style={{ textAlign: "center", padding: "6px 0 2px" }}><button type="button" className="pill-btn" onClick={() => loadPast(past.items.length)} disabled={loadingPast}>{loadingPast ? "Loading…" : "Load more"}</button></div>}
          </div>
        </section>
      )}
    </div>
  );
}
