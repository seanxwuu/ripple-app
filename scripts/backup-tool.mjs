// Lists, checks and restores Ripple backups. Run through deploy/restore.sh on
// the server; it works on the folder in HUB_DATA_DIR (default .data).
//
//   node scripts/backup-tool.mjs list
//   node scripts/backup-tool.mjs verify <file>
//   node scripts/backup-tool.mjs restore latest | <file name> | <path> | gs://bucket/object
//
// A restore first checks the backup reads back whole, then sets the current
// database aside as before-restore-<time>.db, so a restore can itself be undone.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const DATA = path.resolve(process.env.HUB_DATA_DIR || ".data");
const BACKUPS = path.join(DATA, "backups");
const DB = path.join(DATA, "hub.db");
const [, , command = "list", target = ""] = process.argv;
const fail = (message) => { console.error(message); process.exit(1); };
const stamp = () => new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
const list = () => (fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).filter((f) => /^hub-[\d-]+\.db$/.test(f)).sort().reverse() : []);

function verify(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const check = db.prepare("PRAGMA integrity_check").get()?.integrity_check;
    if (check !== "ok") fail(`That backup failed its integrity check (${check}). Nothing was changed.`);
    const documents = db.prepare("SELECT COUNT(*) AS n FROM docs").get().n;
    const workspaces = db.prepare("SELECT COUNT(DISTINCT workspace) AS n FROM docs").get().n;
    return { documents, workspaces };
  } finally {
    db.close();
  }
}

async function fromBucket(address) {
  const [, bucket, object] = /^gs:\/\/([^/]+)\/(.+)$/.exec(address) ?? [];
  if (!bucket) fail("A bucket address looks like gs://my-bucket/ripple/database/hub-20260101-031700.db.gz");
  const metadata = (process.env.HUB_METADATA_BASE || "http://metadata.google.internal").replace(/\/+$/, "");
  const gcs = (process.env.HUB_GCS_BASE || "https://storage.googleapis.com").replace(/\/+$/, "");
  const auth = await fetch(`${metadata}/computeMetadata/v1/instance/service-accounts/default/token`, { headers: { "Metadata-Flavor": "Google" } }).then((r) => r.json()).catch(() => fail("This server could not sign in to Google Cloud to read the bucket."));
  const res = await fetch(`${gcs}/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(object)}?alt=media`, { headers: { Authorization: `Bearer ${auth.access_token}` } });
  if (!res.ok) fail(`The bucket would not give that file (${res.status}).`);
  let bytes = Buffer.from(await res.arrayBuffer());
  if (object.endsWith(".gz")) bytes = zlib.gunzipSync(bytes);
  fs.mkdirSync(BACKUPS, { recursive: true });
  const file = path.join(BACKUPS, `from-bucket-${stamp()}.db`);
  fs.writeFileSync(file, bytes);
  return file;
}

if (command === "list") {
  const all = list();
  if (!all.length) console.log(`No backups in ${BACKUPS} yet.`);
  for (const f of all) console.log(`${f}  ${(fs.statSync(path.join(BACKUPS, f)).size / 1e6).toFixed(1)} MB`);
} else if (command === "verify" || command === "restore") {
  if (!target) fail(`Say which backup: latest, a file name from "list", a path, or a gs:// address.`);
  let file;
  if (target.startsWith("gs://")) file = await fromBucket(target);
  else if (target === "latest") file = list()[0] ? path.join(BACKUPS, list()[0]) : fail("There are no backups to restore.");
  else file = fs.existsSync(target) ? path.resolve(target) : path.join(BACKUPS, path.basename(target));
  if (!fs.existsSync(file)) fail(`No backup at ${file}.`);
  const found = verify(file);
  console.log(`${path.basename(file)} reads back whole: ${found.documents} documents across ${found.workspaces} workspaces.`);
  if (command === "restore") {
    if (fs.existsSync(DB)) {
      // Fold in anything still waiting to be written, then set the current database aside.
      try { const live = new DatabaseSync(DB); live.exec("PRAGMA wal_checkpoint(TRUNCATE)"); live.close(); } catch {}
      fs.mkdirSync(BACKUPS, { recursive: true });
      const aside = path.join(BACKUPS, `before-restore-${stamp()}.db`);
      fs.copyFileSync(DB, aside);
      console.log(`The database as it was is kept at ${aside}.`);
    }
    for (const extra of ["-wal", "-shm"]) fs.rmSync(DB + extra, { force: true });
    fs.copyFileSync(file, DB);
    const now = verify(DB);
    console.log(`Restored. The database now holds ${now.documents} documents across ${now.workspaces} workspaces.`);
  }
} else fail(`Unknown command "${command}". Use list, verify or restore.`);
