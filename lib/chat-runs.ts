import { chat, steerChat, type Ripple } from "./chat";
import { saveConversation, type SavedTurn } from "./conversations";
import { currentWorkspace } from "./session";
import * as store from "./store";

/**
 * Crest's work, run on the server rather than inside one browser request. The browser starts a run and then
 * looks in on it, so the answer shows as it is written, and closing the tab does not stop it: the answer is saved
 * to the conversation, and messages queued behind it go out one after another by themselves.
 */
type Message = { role: "user" | "assistant"; content: string; images?: { type: string; data: string }[] };
type Result = { reply: string; actions?: { summary: string; href?: string }[]; followups?: string[]; confirms?: { id: string; summary: string; detail: string }[]; steered?: string[] };
type Run = {
  id: string; key: string; me: string; who: string; status: "running" | "done" | "failed" | "stopped";
  partial: string; result?: Result; next?: { run: string; text: string };
  /** The conversation as the screen shows it, up to and including the message being answered. */
  shown: SavedTurn[]; conversation: string; stopper: AbortController; endedAt?: number; delivered?: boolean;
};
type Start = { me: string; who: string; room: string; context: string; lang: string; voice: boolean; ripple: Ripple; messages: Message[]; shown: unknown; conversation?: string; queue?: unknown };

const runs = new Map<string, Run>();
/** Messages waiting behind the run in progress, by person and chat. */
const queues = new Map<string, string[]>();
const latest = new Map<string, string>();
const KEEP_MS = 30 * 60_000;

const keyOf = (who: string, room: string) => `${currentWorkspace()}|${who}|${room.slice(0, 60)}`;
const cleanQueue = (q: unknown) => (Array.isArray(q) ? q : []).map((t) => String(t ?? "").trim().slice(0, 8000)).filter(Boolean).slice(0, 20);
// The line of next asks is for the message box: it never shows while the answer is being written.
const visible = (text: string) => {
  let t = text.replace(/\n?[ \t]*\**NEXT:\**[ \t]*[^\n]*\s*$/, "");
  const at = t.lastIndexOf("\n") + 1;
  if (/^[ \t]*\**(N|NE|NEX|NEXT)$/.test(t.slice(at))) t = t.slice(0, at);
  return t.trimEnd();
};

function sweep() {
  const now = Date.now();
  for (const [id, run] of runs) if (run.endedAt && now - run.endedAt > KEEP_MS) runs.delete(id);
}

export function startRun(input: Start): { run: string; conversation: string } {
  sweep();
  const key = keyOf(input.who, input.room);
  const before = runs.get(latest.get(key) ?? "");
  if (before?.status === "running") throw new Error("Crest is still working on your last message. Queue this one or press Stop first.");
  if (input.queue !== undefined) queues.set(key, cleanQueue(input.queue));
  return begin(key, input, input.messages, saveConversation(input.who, input.conversation, input.shown).id);
}

function begin(key: string, input: Start, messages: Message[], conversation: string): { run: string; conversation: string } {
  const run: Run = { id: store.id("run"), key, me: input.me, who: input.who, status: "running", partial: "", shown: (Array.isArray(input.shown) ? input.shown : []) as SavedTurn[], conversation, stopper: new AbortController() };
  runs.set(run.id, run);
  latest.set(key, run.id);
  void (async () => {
    try {
      const out = await chat(messages, input.me, input.context, input.lang, run.stopper.signal, input.ripple, input.who, input.voice, run.id, (text) => { run.partial = visible(text); });
      if (run.stopper.signal.aborted) { run.status = "stopped"; return; }
      run.result = out;
      const steered: SavedTurn[] = (out.steered ?? []).map((t) => ({ role: "user", content: t, steer: true } as SavedTurn));
      const done: SavedTurn[] = [...run.shown, ...steered, { role: "assistant", content: out.reply, ...(out.actions?.length ? { actions: out.actions } : {}), ...(out.confirms?.length ? { confirms: out.confirms } : {}) } as SavedTurn];
      try { saveConversation(input.who, conversation, done); } catch {}
      // The next queued message goes out by itself, unless Crest is waiting for a Confirm.
      const waiting = queues.get(key) ?? [];
      if (waiting.length && !out.confirms?.length) {
        const text = waiting.shift()!;
        const shown = [...done, { role: "user", content: text, shown: text } as SavedTurn];
        try { saveConversation(input.who, conversation, shown); } catch {}
        const then = begin(key, { ...input, shown, voice: false }, [
          ...messages.map(({ role, content }) => ({ role, content })),
          ...(out.steered ?? []).map((t) => ({ role: "user" as const, content: t })),
          { role: "assistant" as const, content: out.reply },
          { role: "user" as const, content: text },
        ], conversation);
        run.next = { run: then.run, text };
      }
      run.status = "done";
    } catch (error) {
      run.status = run.stopper.signal.aborted ? "stopped" : "failed";
      run.result = { reply: error instanceof Error ? error.message : String(error) };
    } finally {
      run.endedAt = Date.now();
    }
  })();
  return { run: run.id, conversation };
}

const mine = (who: string, id: string) => { const run = runs.get(id); return run && run.who === who && run.key.startsWith(`${currentWorkspace()}|`) ? run : null; };

/** How a run is doing: what is written so far, and the whole answer once it is done. */
export function readRun(who: string, id: string) {
  const run = mine(who, id);
  if (!run) return { status: "gone" as const };
  const ended = run.status !== "running";
  if (ended) run.delivered = true;
  // A run that did not hand over to the next message gives the queue back to the screen.
  const queue = queues.get(run.key) ?? [];
  if (ended && !run.next && latest.get(run.key) === run.id) queues.delete(run.key);
  return { status: run.status, partial: run.partial, queue, conversation: run.conversation, ...(ended ? { result: run.result, next: run.next } : {}) };
}

export function stopRun(who: string, id: string) {
  const run = mine(who, id);
  if (run?.status === "running") run.stopper.abort();
  return { ok: Boolean(run) };
}

/** Something added to the answer in progress. */
export function steerRun(who: string, id: string, text: string) {
  const run = mine(who, id);
  return { ok: Boolean(run && run.status === "running" && steerChat(run.me, run.id, text)) };
}

/** Changes to the queue while a run is in progress. With nothing running the screen keeps the queue itself. */
export function editQueue(who: string, room: string, op: string, text: string, index: number) {
  const key = keyOf(who, room);
  if (runs.get(latest.get(key) ?? "")?.status !== "running") return { ok: false, queue: [] as string[] };
  const queue = queues.get(key) ?? [];
  if (op === "add") { const words = text.trim().slice(0, 8000); if (words && queue.length < 20) queue.push(words); }
  else if (op === "first") { const words = text.trim().slice(0, 8000); if (words) queue.unshift(words); }
  else if (op === "remove") { if (queue[index] === text) queue.splice(index, 1); }
  else if (op === "clear") queue.length = 0;
  queues.set(key, queue);
  return { ok: true, queue };
}

/** For a screen that has just opened: the run still going for this chat, or one that finished while nobody was looking. */
export function currentRun(who: string, room: string) {
  sweep();
  const run = runs.get(latest.get(keyOf(who, room)) ?? "");
  if (!run || run.who !== who) return { run: null };
  if (run.status === "running") return { run: run.id, status: run.status, conversation: run.conversation, shown: run.shown, queue: queues.get(run.key) ?? [] };
  if (run.status === "done" && !run.delivered) { run.delivered = true; return { run: null, finished: run.conversation }; }
  return { run: null };
}
