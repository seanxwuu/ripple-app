import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import { get, put } from "@vercel/blob";

// Public-demo mode (HUB_PUBLIC_DEMO=1): every visitor gets a private sandbox
// keyed by a cookie. All state for the request is loaded once, kept in memory
// while the handler runs, and written back once at the end, so it works on
// serverless hosts with no shared disk. State lives in Vercel Blob when a
// store is connected, otherwise in process memory (local testing only).
export type Session = { data: Record<string, unknown>; dirty: boolean; pending: Promise<unknown>[] };

export const PUBLIC_DEMO = process.env.HUB_PUBLIC_DEMO === "1";
export const SESSION_COOKIE = "hub_sid";

const als = new AsyncLocalStorage<Session>();

// Outside the demo, data is partitioned by workspace. With login switched on
// each request runs inside its user's workspace; without it there is one,
// "local". Background jobs started in a request keep that request's workspace.
const workspaceAls = new AsyncLocalStorage<string>();
export const currentWorkspace = () => workspaceAls.getStore() ?? "local";
export const withWorkspace = <T>(workspaceId: string, fn: () => T): T => workspaceAls.run(workspaceId, fn);
// On globalThis so every route bundle in the process shares it.
const memory = ((globalThis as { __hubSessions?: Map<string, string> }).__hubSessions ??= new Map());
const useBlob = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);

export function currentSession() {
  return als.getStore();
}

export function validSid(sid?: string) {
  return sid && /^[a-f0-9]{32}$/.test(sid) ? sid : null;
}

export function newSid() {
  return crypto.randomBytes(16).toString("hex");
}

async function load(sid: string): Promise<Record<string, unknown>> {
  if (!useBlob()) return JSON.parse(memory.get(sid) ?? "{}");
  const found = await get(`sessions/${sid}.json`, { access: "private", useCache: false });
  if (!found || found.statusCode !== 200) return {};
  return JSON.parse(await new Response(found.stream).text());
}

async function save(sid: string, data: Record<string, unknown>) {
  const body = JSON.stringify(data);
  if (!useBlob()) return void memory.set(sid, body);
  await put(`sessions/${sid}.json`, body, { access: "private", allowOverwrite: true, contentType: "application/json" });
}

export async function withSession<T>(sid: string, fn: () => Promise<T>): Promise<T> {
  const session: Session = { data: await load(sid), dirty: false, pending: [] };
  return als.run(session, async () => {
    try {
      return await fn();
    } finally {
      // Background jobs can't outlive a serverless request: let them finish.
      while (session.pending.length) await session.pending.shift()!.catch(() => {});
      if (session.dirty) await save(sid, session.data);
    }
  });
}
