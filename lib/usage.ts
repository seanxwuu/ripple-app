import * as store from "./store";
import { currentWorkspace, PUBLIC_DEMO } from "./session";

// What a workspace has used on its connected tools: how many times the model
// was called (and how much text went in and out), how many accounts a data
// provider looked up, how many searches and scrapes ran, how many messages
// went out. Counted per day so a bill never comes as a surprise. These are
// counts of calls Ripple made, not prices: each tool charges its own way.

export type Kind = "model" | "lookup" | "search" | "scrape" | "send" | "media";
type Month = Record<string, Record<string, number>>; // day → "kind:tool" → count

const monthKey = (d = new Date()) => `usage-${d.toISOString().slice(0, 7)}`;
const today = () => new Date().toISOString().slice(0, 10);

/** Counts one use of a tool. `tokens` adds the text sent to and received from a model. Never throws: counting must not break the work being counted. */
export function meter(kind: Kind, tool: string, n = 1, tokens?: { in?: number; out?: number }) {
  if (PUBLIC_DEMO || !tool) return;
  try {
    const key = monthKey();
    const month = store.read<Month>(key, {});
    const day = (month[today()] ??= {});
    day[`${kind}:${tool}`] = (day[`${kind}:${tool}`] ?? 0) + n;
    if (tokens?.in) day[`tokens-in:${tool}`] = (day[`tokens-in:${tool}`] ?? 0) + tokens.in;
    if (tokens?.out) day[`tokens-out:${tool}`] = (day[`tokens-out:${tool}`] ?? 0) + tokens.out;
    store.write(key, month);
  } catch {}
}

// ---------- Whether each connection is working ----------
// Noted whenever a connected tool answers or fails, so a key that expired or a
// plan that ran out shows up on the Health page instead of as silent empty results.
export type Health = Record<string, { ok: boolean; at: string; message?: string; fails?: number }>;
export function noteConnection(id: string, ok: boolean, message = "") {
  if (PUBLIC_DEMO || !id) return;
  try {
    const all = store.read<Health>("connection-health", {});
    const before = all[id];
    // A success is only written when it changes something, to keep this off the hot path.
    if (ok && before?.ok && Date.parse(before.at) > Date.now() - 3600_000) return;
    all[id] = ok ? { ok: true, at: new Date().toISOString() } : { ok: false, at: new Date().toISOString(), message: message.slice(0, 300), fails: (before?.ok === false ? before.fails ?? 1 : 0) + 1 };
    store.write("connection-health", all);
  } catch {}
}
export const connectionHealth = (workspace = currentWorkspace()) => store.read<Health>("connection-health", {}, workspace);

const LABELS: Record<Kind, string> = { model: "Model calls", lookup: "Lookups", search: "Web searches", scrape: "Pages read", send: "Posts and replies sent", media: "Videos, pictures and audio made" };

/** This month, today and last month for one workspace, one row per kind of use and tool. */
export function usageOverview(workspace = currentWorkspace()) {
  const now = new Date();
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const thisMonth = store.read<Month>(monthKey(now), {}, workspace);
  const lastMonth = store.read<Month>(monthKey(last), {}, workspace);
  const sum = (month: Month, key: string, day?: string) => Object.entries(month).reduce((n, [d, counts]) => n + (!day || d === day ? counts[key] ?? 0 : 0), 0);
  const keys = new Set([...Object.values(thisMonth), ...Object.values(lastMonth)].flatMap((counts) => Object.keys(counts)).filter((k) => !k.startsWith("tokens-")));
  const rows = [...keys].map((key) => {
    const [kind, ...rest] = key.split(":");
    const tool = rest.join(":");
    return {
      kind: kind as Kind, label: LABELS[kind as Kind] ?? kind, tool,
      today: sum(thisMonth, key, today()), month: sum(thisMonth, key), lastMonth: sum(lastMonth, key),
      tokensIn: kind === "model" ? sum(thisMonth, `tokens-in:${tool}`) : 0, tokensOut: kind === "model" ? sum(thisMonth, `tokens-out:${tool}`) : 0,
    };
  }).sort((a, b) => Object.keys(LABELS).indexOf(a.kind) - Object.keys(LABELS).indexOf(b.kind) || b.month - a.month);
  return { month: now.toISOString().slice(0, 7), rows };
}
