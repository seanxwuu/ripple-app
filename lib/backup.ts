import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Readable } from "node:stream";
import type { DatabaseSync } from "node:sqlite";
import * as store from "./store";
import { PUBLIC_DEMO } from "./session";

// Backups. Once a day the app writes a complete copy of its database to
// /data/backups, opens that copy to prove it can be read back, and keeps the
// newest 14. Those sit on the same disk as the database, so on their own they
// only protect against a bad update or a mistake. With a Google Cloud Storage
// bucket named (HUB_BACKUP_BUCKET, or on the Health page), each backup is also
// copied there, along with uploaded pictures and videos, so losing the disk
// does not lose the data. The server signs in to the bucket as itself (the
// VM's own service account), so no key is stored.
//
// Saved API keys inside a backup are encrypted with HUB_SECRET from
// deploy/.env. Keep a copy of that file somewhere else: a backup restored
// without it has every list and campaign but none of the saved keys.

const SYSTEM = "_system";
const KEEP = 14;
const KEEP_OFFSITE = 30;
const DAY = 864e5;

export type BackupState = {
  lastAt?: string; file?: string; bytes?: number; documents?: number; verified?: boolean; error?: string;
  offsite?: { at: string; ok: boolean; bucket: string; object?: string; error?: string; mediaFiles?: number };
};
type Settings = { bucket: string };

const dir = () => path.join(store.dataDir(), "backups");
const state = () => store.read<BackupState>("backup-state", {}, SYSTEM);
const settings = (): Settings => ({ bucket: (store.read<Partial<Settings>>("backup-settings", {}, SYSTEM).bucket ?? process.env.HUB_BACKUP_BUCKET ?? "").trim() });

/** Opens a backup file and checks it is a whole, readable database. Returns how many documents it holds. */
export function verifyBackup(file: string): number {
  const { DatabaseSync: Database } = process.getBuiltinModule("node:sqlite") as { DatabaseSync: typeof DatabaseSync };
  const db = new Database(file, { readOnly: true });
  try {
    const check = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: string } | undefined;
    if (check?.integrity_check !== "ok") throw new Error(`The backup failed its integrity check: ${check?.integrity_check ?? "no answer"}`);
    return Number((db.prepare("SELECT COUNT(*) AS n FROM docs").get() as { n: number }).n);
  } finally {
    db.close();
  }
}

export const listBackups = () =>
  fs.existsSync(dir()) ? fs.readdirSync(dir()).filter((f) => /^hub-[\d-]+\.db$/.test(f)).sort().reverse().map((f) => ({ file: f, bytes: fs.statSync(path.join(dir(), f)).size, at: fs.statSync(path.join(dir(), f)).mtime.toISOString() })) : [];

/** The path of a backup by its file name, or null if there is no such backup. Names are checked so nothing else on disk can be reached. */
export function backupPath(file: string) {
  if (!/^hub-[\d-]+\.db$/.test(file)) return null;
  const full = path.join(dir(), file);
  return fs.existsSync(full) ? full : null;
}

// ---------- Google Cloud Storage, signed in as the server itself ----------
const GCS = () => (process.env.HUB_GCS_BASE || "https://storage.googleapis.com").replace(/\/+$/, "");
const METADATA = () => (process.env.HUB_METADATA_BASE || "http://metadata.google.internal").replace(/\/+$/, "");

async function token() {
  let res: Response;
  try {
    res = await fetch(`${METADATA()}/computeMetadata/v1/instance/service-accounts/default/token`, { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(8000) });
  } catch {
    throw new Error("This server could not sign in to Google Cloud. Copying backups to a bucket works on a Google Cloud VM whose service account can write to the bucket.");
  }
  if (!res.ok) throw new Error(`Google Cloud would not sign this server in (${res.status}). Give the VM's service account access to Cloud Storage.`);
  return String((await res.json()).access_token ?? "");
}

async function upload(bucket: string, object: string, body: Readable, auth: string) {
  const res = await fetch(`${GCS()}/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(object)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/octet-stream" },
    body: Readable.toWeb(body) as unknown as BodyInit,
    // @ts-expect-error Node needs this to send a stream; the DOM types do not know it.
    duplex: "half",
    signal: AbortSignal.timeout(20 * 60_000),
  });
  if (!res.ok) throw new Error(`The bucket refused the upload (${res.status}): ${(await res.text()).slice(0, 200)}${res.status === 403 ? ". Give the VM's service account the Storage Object Admin role on the bucket, and the VM the read-write storage access scope." : res.status === 404 ? ". Check the bucket's name." : ""}`);
}

async function listObjects(bucket: string, prefix: string, auth: string) {
  const out: { name: string; size: number }[] = [];
  let page = "";
  do {
    const res = await fetch(`${GCS()}/storage/v1/b/${encodeURIComponent(bucket)}/o?prefix=${encodeURIComponent(prefix)}&fields=items(name,size),nextPageToken${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`, { headers: { Authorization: `Bearer ${auth}` }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`The bucket could not be read (${res.status}).`);
    const data = await res.json();
    for (const item of data.items ?? []) out.push({ name: String(item.name), size: Number(item.size) });
    page = data.nextPageToken ?? "";
  } while (page && out.length < 20000);
  return out;
}

/** Copies the newest backup, and any uploads not there yet, to the bucket. */
async function copyOffsite(bucket: string, file: string): Promise<{ object: string; mediaFiles: number }> {
  const auth = await token();
  const object = `ripple/database/${path.basename(file)}.gz`;
  await upload(bucket, object, fs.createReadStream(file).pipe(zlib.createGzip()), auth);
  // Older copies beyond the newest 30 are removed.
  const copies = (await listObjects(bucket, "ripple/database/", auth)).map((o) => o.name).sort().reverse();
  for (const old of copies.slice(KEEP_OFFSITE)) await fetch(`${GCS()}/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(old)}`, { method: "DELETE", headers: { Authorization: `Bearer ${auth}` } }).catch(() => {});
  // Uploaded pictures and videos: only what the bucket does not already have at that size.
  const media = path.join(store.dataDir(), "media");
  let mediaFiles = 0;
  if (fs.existsSync(media)) {
    const have = new Map((await listObjects(bucket, "ripple/media/", auth)).map((o) => [o.name, o.size]));
    for (const workspace of fs.readdirSync(media)) {
      const folder = path.join(media, workspace);
      if (!fs.statSync(folder).isDirectory()) continue;
      for (const name of fs.readdirSync(folder)) {
        const full = path.join(folder, name);
        const target = `ripple/media/${workspace}/${name}`;
        if (have.get(target) === fs.statSync(full).size) continue;
        await upload(bucket, target, fs.createReadStream(full), auth);
        mediaFiles++;
      }
    }
  }
  return { object, mediaFiles };
}

let running: Promise<BackupState> | null = null;

/** Makes a backup now: a snapshot, a check that it reads back, a tidy-up of old ones, and the copy to the bucket if one is set. */
export function runBackup(): Promise<BackupState> {
  if (PUBLIC_DEMO) return Promise.resolve({});
  return (running ??= (async () => {
    const next: BackupState = { lastAt: new Date().toISOString() };
    try {
      fs.mkdirSync(dir(), { recursive: true });
      const file = path.join(dir(), `hub-${next.lastAt!.replace(/[-:T]/g, "").slice(0, 14).replace(/^(\d{8})/, "$1-")}.db`);
      fs.rmSync(file, { force: true }); // two backups in the same second share a name
      store.snapshot(file);
      next.file = path.basename(file);
      next.bytes = fs.statSync(file).size;
      next.documents = verifyBackup(file);
      next.verified = true;
      for (const old of listBackups().slice(KEEP)) fs.rmSync(path.join(dir(), old.file), { force: true });
      const { bucket } = settings();
      if (bucket) {
        try {
          const copied = await copyOffsite(bucket, file);
          next.offsite = { at: new Date().toISOString(), ok: true, bucket, ...copied };
        } catch (error) {
          next.offsite = { at: new Date().toISOString(), ok: false, bucket, error: error instanceof Error ? error.message : String(error) };
        }
      }
    } catch (error) {
      next.error = error instanceof Error ? error.message : String(error);
      // The last good backup's details are kept, so it is clear what there is to fall back on.
      const before = state();
      Object.assign(next, { file: before.file, bytes: before.bytes, documents: before.documents, verified: before.verified, offsite: before.offsite, lastAt: before.lastAt, error: next.error, failedAt: new Date().toISOString() });
    }
    store.write("backup-state", next, SYSTEM);
    return next;
  })().finally(() => { running = null; }));
}

export function backupOverview() {
  const s = state();
  return { ...s, bucket: settings().bucket, bucketFromEnvironment: Boolean(process.env.HUB_BACKUP_BUCKET) && !store.read<Partial<Settings>>("backup-settings", {}, SYSTEM).bucket, backups: listBackups(), keep: KEEP, overdue: !s.lastAt || Date.parse(s.lastAt) < Date.now() - 1.5 * DAY };
}

export function saveBackupSettings(input: Record<string, unknown>) {
  const bucket = String(input.bucket ?? "").trim().replace(/^gs:\/\//, "").replace(/\/+$/, "");
  if (bucket && !/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(bucket)) throw new Error("That is not a bucket name. Use the name alone, like my-ripple-backups.");
  store.write("backup-settings", { bucket }, SYSTEM);
  return { bucket };
}

// Checked every half hour: a backup is made once the last one is a day old.
const timers = globalThis as unknown as { __hubBackupTimer?: ReturnType<typeof setInterval> };
export function ensureBackups() {
  if (timers.__hubBackupTimer || PUBLIC_DEMO) return;
  const due = () => { const last = state().lastAt; if (!last || Date.parse(last) < Date.now() - DAY + 30 * 60_000) runBackup().catch(() => {}); };
  timers.__hubBackupTimer = setInterval(due, 30 * 60_000);
  timers.__hubBackupTimer.unref?.();
  setTimeout(due, 90_000).unref?.();
}
