import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { currentSession, currentWorkspace } from "./session";

// Storage. Outside the public demo this is one SQLite file (Node's built-in
// driver, no extra service): a document table and a cache table, both
// partitioned by workspace. In the public demo, documents live in the
// visitor's own sandbox instead (see session.ts) and SQLite is never opened.
const DIR = path.resolve(/*turbopackIgnore: true*/ process.env.HUB_DATA_DIR || ".data");

type Statements = Record<"get" | "put" | "del" | "cacheGet" | "cachePut" | "purgeDocs" | "purgeCache", StatementSync>;
const g = globalThis as unknown as { __hubDb?: Statements; __hubRaw?: DatabaseSync };

function sql(): Statements {
  if (g.__hubDb) return g.__hubDb;
  // Loaded this way so bundlers and hosts that never reach this line don't need the module.
  const { DatabaseSync: Database } = process.getBuiltinModule("node:sqlite") as { DatabaseSync: typeof DatabaseSync };
  fs.mkdirSync(DIR, { recursive: true });
  const db = new Database(path.join(DIR, "hub.db"));
  g.__hubRaw = db;
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS docs (workspace TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (workspace, key));
    CREATE TABLE IF NOT EXISTS cache (workspace TEXT NOT NULL, ns TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (workspace, ns, key));
  `);
  return (g.__hubDb = {
    get: db.prepare("SELECT value FROM docs WHERE workspace = ? AND key = ?"),
    put: db.prepare("INSERT INTO docs VALUES (?, ?, ?, ?) ON CONFLICT (workspace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"),
    del: db.prepare("DELETE FROM docs WHERE workspace = ? AND key = ?"),
    cacheGet: db.prepare("SELECT value FROM cache WHERE workspace = ? AND ns = ? AND key = ?"),
    purgeDocs: db.prepare("DELETE FROM docs WHERE workspace = ?"),
    purgeCache: db.prepare("DELETE FROM cache WHERE workspace = ?"),
    cachePut: db.prepare("INSERT INTO cache VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace, ns, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"),
  });
}

const now = () => new Date().toISOString();

// Everyone in a workspace works on the same brand, library, posts and connections.
// The "<company>~<person>" form below is kept from the codebase Ripple started from:
// nothing creates such environments here (see environmentOf in auth.ts), but stored
// documents written that way would still be read correctly.
const COMPANY = new Set(["connection-health", "brain", "brand", "profiles", "learnings"]);
const BOSS_ONLY = new Set(["brand"]);
const companyKey = (name: string) => COMPANY.has(name) || name.startsWith("knowledge") || name.startsWith("usage-");
/** The company an environment belongs to (itself, unless it is a teammate's). */
export const companyOf = (workspace: string) => workspace.split("~")[0];
const home = (name: string, workspace: string) => (workspace.includes("~") && companyKey(name) ? companyOf(workspace) : workspace);

export function read<T>(name: string, fallback: T, workspace = currentWorkspace()): T {
  const session = currentSession();
  if (session) return name in session.data ? (session.data[name] as T) : fallback;
  const row = sql().get.get(home(name, workspace), name) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : fallback;
}

export function write(name: string, value: unknown, workspace = currentWorkspace()) {
  const session = currentSession();
  if (session) {
    session.data[name] = value;
    session.dirty = true;
    return;
  }
  if (workspace.includes("~") && BOSS_ONLY.has(name)) throw new Error("Only the owner or an admin can change the company's details. Ask them to make this change.");
  sql().put.run(home(name, workspace), name, JSON.stringify(value), now());
}

export function remove(name: string, workspace = currentWorkspace()) {
  const session = currentSession();
  if (session) {
    delete session.data[name];
    session.dirty = true;
    return;
  }
  sql().del.run(home(name, workspace), name);
}

/** Deletes everything one workspace has stored: posts, comments, connections, keys and cache. */
export function purge(workspace: string) {
  if (!workspace || workspace === "_system" || workspace === "local") throw new Error("That workspace cannot be wiped.");
  sql().purgeDocs.run(workspace);
  sql().purgeCache.run(workspace);
  // And every teammate's environment inside it.
  if (!workspace.includes("~")) {
    const inside = `${workspace.replace(/[\\%_]/g, "\\$&")}~%`;
    g.__hubRaw!.prepare("DELETE FROM docs WHERE workspace LIKE ? ESCAPE '\\'").run(inside);
    g.__hubRaw!.prepare("DELETE FROM cache WHERE workspace LIKE ? ESCAPE '\\'").run(inside);
  }
}

export function id(prefix: string) {
  return `${prefix}_${crypto.randomBytes(5).toString("hex")}`;
}

export function hash(text: string) {
  return crypto.createHash("sha1").update(text).digest("hex");
}

// A small cache: one namespace per use, so a repeated lookup costs nothing.
export function cacheGet<T>(ns: string, key: string): T | undefined {
  const session = currentSession();
  if (session) return ((session.data[`cache-${ns}`] ?? {}) as Record<string, T>)[key];
  const row = sql().cacheGet.get(companyOf(currentWorkspace()), ns, key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : undefined;
}

export function cacheSet(ns: string, key: string, value: unknown) {
  const session = currentSession();
  if (session) {
    ((session.data[`cache-${ns}`] ??= {}) as Record<string, unknown>)[key] = value;
    session.dirty = true;
    return;
  }
  sql().cachePut.run(companyOf(currentWorkspace()), ns, key, JSON.stringify(value), now());
}

/** Kept for callers that batch cache writes; SQLite writes are already durable. */
export function cacheFlush() {}

/** Where the database, uploads and backups live. */
export const dataDir = () => DIR;

/** Writes a complete, consistent copy of the database to a file while the app keeps running. */
export function snapshot(file: string) {
  sql();
  if (!/^[\w./ -]+$/.test(file)) throw new Error("That is not a usable file name for a backup.");
  g.__hubRaw!.exec(`VACUUM INTO '${file}'`);
}

/** Every stored document's workspace and name, for work that spans workspaces (never the contents). */
export function allKeys(prefix = ""): { workspace: string; key: string }[] {
  sql();
  return g.__hubRaw!.prepare("SELECT workspace, key FROM docs WHERE key LIKE ?").all(`${prefix.replace(/[%_]/g, "")}%`) as { workspace: string; key: string }[];
}

/** The largest stored documents, for the admin's health page (sizes only, never the contents). */
export function biggest(limit = 6): { workspace: string; key: string; bytes: number }[] {
  sql();
  return g.__hubRaw!.prepare("SELECT workspace, key, length(value) AS bytes FROM docs ORDER BY length(value) DESC LIMIT ?").all(limit) as { workspace: string; key: string; bytes: number }[];
}
