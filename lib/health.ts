import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "./store";
import * as auth from "./auth";
import { backupOverview } from "./backup";
import { liveJobs } from "./jobs";
import { CONNECTORS } from "./connections";
import { usageOverview, type Health } from "./usage";
import type { Post } from "./posts";

// One page for whoever runs the server: is it backed up, is the disk filling,
// what is running, what failed to send, and which connections have stopped
// working. It reads across every workspace, so it is for the admin only.

const DAY = 864e5;

function folderBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? folderBytes(full) : fs.statSync(full).size;
  }
  return total;
}

// Memory, as the app sees it. Inside the container the limit and the high-water mark come from the
// container's own counters; elsewhere the machine's memory stands in. The app also keeps its own
// high-water mark, sampled once a minute, for systems that do not report one.
const counter = (file: string) => { try { const v = fs.readFileSync(`/sys/fs/cgroup/${file}`, "utf8").trim(); return /^\d+$/.test(v) ? Number(v) : null; } catch { return null; } };
const seen = globalThis as unknown as { __hubPeak?: number; __hubPeakTimer?: ReturnType<typeof setInterval> };
function memoryNow() {
  const used = counter("memory.current") ?? process.memoryUsage().rss;
  seen.__hubPeak = Math.max(seen.__hubPeak ?? 0, used);
  return used;
}
export function ensureMemoryWatch() {
  if (seen.__hubPeakTimer) return;
  seen.__hubPeakTimer = setInterval(memoryNow, 60_000);
  seen.__hubPeakTimer.unref?.();
  memoryNow();
}
function memoryOverview() {
  const used = memoryNow();
  const machine = os.totalmem();
  const limit = Math.min(counter("memory.max") ?? machine, machine);
  const peak = Math.max(counter("memory.peak") ?? 0, seen.__hubPeak ?? used);
  const swap = counter("memory.swap.current") ?? 0;
  const share = peak / limit;
  // What the whole server has left, which is a different question from how much room the app has.
  let available = os.freemem();
  try { const found = fs.readFileSync("/proc/meminfo", "utf8").match(/MemAvailable:\s+(\d+) kB/); if (found) available = Number(found[1]) * 1024; } catch {}
  // In plain words: how close the app has come to its own ceiling since it started. A small server
  // moves idle memory onto disk as a matter of course, so that alone is not a reason to upgrade; it
  // only counts when the app is also near its ceiling or the server itself has almost nothing left.
  const serverShort = available < machine * 0.1;
  const state = share > 0.85 ? "tight" : share > 0.6 || (serverShort && swap > 64e6) ? "close" : "fine";
  return { used, limit, machine, peak, swap, available, serverShort, state, cores: os.cpus().length, load: os.loadavg()[0] };
}

export function healthOverview() {
  const dir = store.dataDir();
  const names = new Map(auth.workspaceNames());
  const nameOf = (id: string) => names.get(id) ?? (id === "local" ? "Main workspace" : id);

  // Disk.
  let disk: { total: number; free: number } | null = null;
  try { const s = fs.statfsSync(dir); disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; } catch {}
  const size = (f: string) => (fs.existsSync(path.join(dir, f)) ? fs.statSync(path.join(dir, f)).size : 0);
  const storage = { database: size("hub.db") + size("hub.db-wal"), uploads: folderBytes(path.join(dir, "media")), backups: folderBytes(path.join(dir, "backups")) };

  // Posts that failed to reach a platform in the last two weeks, across every workspace.
  const failed: { workspace: string; bucket: string; person: string; note: string; at: string }[] = [];
  for (const { workspace, key } of store.allKeys("posts")) {
    if (key !== "posts") continue;
    for (const post of store.read<Post[]>("posts", [], workspace)) {
      for (const [channel, r] of Object.entries(post.results ?? {})) {
        if (r && !r.ok && Date.parse(r.at) > Date.now() - 14 * DAY) failed.push({ workspace: nameOf(workspace), bucket: channel, person: (post.texts?.[channel as keyof Post["texts"]] || post.text || post.title || "Untitled post").slice(0, 80), note: r.error ?? "", at: r.at });
      }
    }
  }
  failed.sort((a, b) => b.at.localeCompare(a.at));

  // Connections whose last use failed.
  const label = new Map(CONNECTORS.map((c) => [c.id, c.name]));
  const broken: { workspace: string; tool: string; message: string; at: string; fails: number }[] = [];
  for (const { workspace } of store.allKeys("connection-health")) {
    for (const [id, h] of Object.entries(store.read<Health>("connection-health", {}, workspace))) {
      if (!h.ok) broken.push({ workspace: nameOf(workspace), tool: label.get(id) ?? id, message: h.message ?? "", at: h.at, fails: h.fails ?? 1 });
    }
  }
  broken.sort((a, b) => b.at.localeCompare(a.at));

  // What each workspace used this month.
  const usage = [...new Set(store.allKeys("usage-").map((k) => k.workspace))].map((workspace) => {
    const rows = usageOverview(workspace).rows;
    const total = (kind: string) => rows.filter((r) => r.kind === kind).reduce((n, r) => n + r.month, 0);
    return { workspace: nameOf(workspace), model: total("model"), media: total("media"), scrapes: total("scrape"), sends: total("send") };
  }).filter((u) => u.model + u.media + u.scrapes + u.sends > 0).sort((a, b) => b.model + b.media - (a.model + a.media));

  // What takes the most room in the database, in plain words.
  const heaviest = store.biggest(6).filter((d) => d.bytes > 200_000).map((d) => {
    const what = d.key.startsWith("knowledge") ? "Crest's sources" : d.key === "posts" ? "Posts" : d.key === "post-stats" ? "Post numbers" : d.key === "comments" ? "Comments and replies" : d.key === "media" ? "The Studio library's index" : d.key.startsWith("conversation") ? "Chats with Crest" : d.key;
    return { workspace: nameOf(d.workspace), what, bytes: d.bytes };
  });

  return {
    memory: memoryOverview(), heaviest,
    backup: backupOverview(),
    disk, storage,
    server: { upSince: new Date(Date.now() - process.uptime() * 1000).toISOString(), memory: process.memoryUsage().rss, workspaces: names.size },
    runs: liveJobs().map((j) => ({ ...j, workspace: nameOf(j.workspace) })),
    failed: failed.slice(0, 100), failedTotal: failed.length,
    broken,
    usage,
  };
}
