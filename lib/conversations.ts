import * as store from "./store";

// Crest conversations, kept so a person can come back to one. Each person
// sees only their own, inside their workspace. Pictures are not kept, only a
// note that one was attached.
export type SavedTurn = { role: "user" | "assistant"; content: string; steer?: boolean; shown?: string; files?: string[]; pictures?: number; actions?: { summary: string; href?: string }[]; confirms?: { id: string; summary: string; detail: string; state?: string; note?: string }[] };
type Conversation = { id: string; owner: string; title: string; createdAt: string; updatedAt: string; turns: SavedTurn[] };

const MAX_KEPT = 200;
const MAX_TURNS = 200;
const all = () => store.read<Conversation[]>("conversations", []);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

function cleanTurns(input: unknown): SavedTurn[] {
  if (!Array.isArray(input)) return [];
  return input.slice(-MAX_TURNS).flatMap((t: any) => {
    if (t?.role !== "user" && t?.role !== "assistant") return [];
    const content = str(t.content, 40_000);
    if (!content) return [];
    return [{
      role: t.role,
      content,
      ...(typeof t.shown === "string" ? { shown: str(t.shown, 8000) } : {}),
      ...(Array.isArray(t.files) && t.files.length ? { files: t.files.slice(0, 6).map((f: unknown) => str(f, 120)) } : {}),
      ...(Number(t.pictures) > 0 ? { pictures: Math.min(Number(t.pictures), 4) } : {}),
      ...(t.steer === true && t.role === "user" ? { steer: true } : {}),
      ...(Array.isArray(t.confirms) && t.confirms.length ? { confirms: t.confirms.slice(0, 12).map((c: any) => ({ id: str(c?.id, 60), summary: str(c?.summary, 300), detail: str(c?.detail, 200), ...(c?.state ? { state: str(c.state, 20) } : {}), ...(c?.note ? { note: str(c.note, 300) } : {}) })) } : {}),
      ...(Array.isArray(t.actions) && t.actions.length ? { actions: t.actions.slice(0, 12).map((a: any) => ({ summary: str(a?.summary, 300), ...(typeof a?.href === "string" && a.href.startsWith("/") ? { href: str(a.href, 200) } : {}) })) } : {}),
    } satisfies SavedTurn];
  });
}

const titleOf = (turns: SavedTurn[]) => {
  const first = turns.find((t) => t.role === "user");
  const text = (first?.shown || first?.files?.[0] || first?.content || "Conversation").replace(/\s+/g, " ").trim();
  return text.length > 70 ? `${text.slice(0, 68)}…` : text;
};

/** A page of the person's conversations, newest first, without their contents. */
export function listConversations(owner: string, offset = 0, limit = 8) {
  const mine = all().filter((c) => c.owner === owner).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const from = Math.max(0, Math.floor(offset) || 0);
  const size = Math.min(Math.max(Math.floor(limit) || 8, 1), 30);
  return {
    total: mine.length,
    items: mine.slice(from, from + size).map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, turns: c.turns.length, last: (c.turns.filter((t) => t.role === "assistant").at(-1)?.content ?? "").replace(/\s+/g, " ").slice(0, 110) })),
  };
}

export function getConversation(owner: string, id: string) {
  return all().find((c) => c.id === id && c.owner === owner) ?? null;
}

/** Saves a conversation's turns: a new one when no id is given (or it is not this person's). */
export function saveConversation(owner: string, id: string | undefined, input: unknown) {
  const turns = cleanTurns(input);
  if (!turns.length) throw new Error("Nothing to save.");
  const list = all();
  const now = new Date().toISOString();
  const existing = id ? list.find((c) => c.id === id && c.owner === owner) : undefined;
  const saved: Conversation = existing ? { ...existing, turns, updatedAt: now } : { id: store.id("chat"), owner, title: titleOf(turns), createdAt: now, updatedAt: now, turns };
  const rest = list.filter((c) => c.id !== saved.id);
  // Keep each person's most recent ones.
  const mine = [saved, ...rest.filter((c) => c.owner === owner)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, MAX_KEPT);
  store.write("conversations", [...mine, ...rest.filter((c) => c.owner !== owner)]);
  return { id: saved.id, title: saved.title };
}

export function deleteConversation(owner: string, id: string) {
  store.write("conversations", all().filter((c) => !(c.id === id && c.owner === owner)));
}
