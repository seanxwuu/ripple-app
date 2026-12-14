import { AsyncLocalStorage } from "node:async_hooks";
import type { Job } from "./types";
import * as store from "./store";
import { currentSession, currentWorkspace, withWorkspace } from "./session";

// Background jobs. On a normal server they run in this process. Two runs that
// write the same list (enrichment, generation) go one after the other, so they
// never overwrite each other; runs on different lists, and everything else
// (signals, CRM sync, pictures and video), go at the same time. They keep live
// progress in memory and the finished record saved to the database. In a demo
// sandbox they are part of the visitor's saved state and finish in-request.
type Live = { job: Job; workspace: string };
const g = globalThis as unknown as { __hubJobs?: Map<string, Live>; __hubQueues?: Map<string, Promise<unknown>> };
const live = (g.__hubJobs ??= new Map());
const queues = (g.__hubQueues ??= new Map());
const HISTORY = 25;
const laneOf = (kind: string) => kind;

function sessionJobs() {
  const session = currentSession();
  return session ? ((session.data.jobs ??= {}) as Record<string, Job>) : null;
}

export function getJob(jobId: string): Job | undefined {
  const inSession = sessionJobs();
  if (inSession) return inSession[jobId];
  const running = live.get(jobId);
  if (running) return running.workspace === currentWorkspace() ? running.job : undefined;
  return store.read<Record<string, Job>>("jobs", {})[jobId];
}

function archive(job: Job) {
  const history = store.read<Record<string, Job>>("jobs", {});
  history[job.id] = job;
  for (const old of Object.keys(history).slice(0, -HISTORY)) delete history[old];
  store.write("jobs", history);
}

/**
 * Starts a background run. `on` names what the run writes to (a list's id): two runs on the same
 * list go one after the other, runs on different lists go at the same time and share the model
 * and data provider fairly (see `turn` below).
 */
export function startJob(kind: string, run: (job: Job) => Promise<unknown>, on = "", resume?: { name: string; params: unknown }, again?: Active): Job {
  const job: Job = { id: again?.id ?? store.id("job"), kind, status: "running", stage: again ? "Picking up after a restart" : "Starting", done: 0, total: 0, log: again ? ["The server restarted during this run. It is carrying on from what was already saved."] : [], stats: {} };
  const settle = (work: Promise<unknown>) =>
    work
      .then((result) => {
        job.result = result;
        job.status = "done";
        job.stage = "Done";
      })
      .catch((error) => {
        job.status = "error";
        job.error = error instanceof Error ? error.message : String(error);
        job.log.push(`Failed: ${job.error}`);
      });

  const session = currentSession();
  const inSession = sessionJobs();
  if (inSession && session) {
    for (const old of Object.keys(inSession).slice(0, -15)) delete inSession[old];
    inSession[job.id] = job;
    session.dirty = true;
    session.pending.push(settle(run(job)));
    return job;
  }

  const workspace = currentWorkspace();
  // Written down so the run can be started again if the server restarts before it finishes.
  if (resume && !again) saveActive([...active(), { id: job.id, kind, on, workspace, name: resume.name, params: resume.params, startedAt: new Date().toISOString(), restarts: 0 }]);
  const lane = `${workspace}\n${laneOf(kind)}${on ? `:${on}` : ""}`;
  live.set(job.id, { job, workspace });
  const ahead = queues.get(lane);
  if (ahead) job.stage = on ? "Waiting for another run on this list to finish" : "Queued behind another run";
  const mine = (ahead ?? Promise.resolve())
    .then(() => settle(inRun.run({ jobId: job.id, workspace }, () => run(job))))
    .then(() => {
      archive(job);
      live.delete(job.id);
      if (resume || again) saveActive(active().filter((a) => a.id !== job.id));
      if (queues.get(lane) === mine) queues.delete(lane);
    });
  queues.set(lane, mine);
  return job;
}

// ---------- Carrying on after a restart ----------
// A run lives in this process, so an update or a crash would lose it. Runs that say how to be
// resumed are kept on a list; when the server comes back, each is started again under the same id
// (so the page watching it carries on) and skips the work it had already saved.
type Active = { id: string; kind: string; on: string; workspace: string; name: string; params: unknown; startedAt: string; restarts: number };
const SYSTEM = "_system";
const active = () => store.read<Active[]>("jobs-active", [], SYSTEM);
const saveActive = (list: Active[]) => store.write("jobs-active", list, SYSTEM);
const resumers = ((globalThis as unknown as { __hubResumers?: Map<string, (params: any) => (job: Job) => Promise<unknown>> }).__hubResumers ??= new Map());

/** Says how a kind of run is started again from its saved parameters. Called once by the module that owns the run. */
export function resumable<P>(name: string, make: (params: P) => (job: Job) => Promise<unknown>) {
  resumers.set(name, make as (params: any) => (job: Job) => Promise<unknown>);
}

const boot = globalThis as unknown as { __hubResumed?: boolean };
/** Once per start of the server: restarts the runs that were under way when it stopped. */
export function resumeJobs() {
  if (boot.__hubResumed) return;
  boot.__hubResumed = true;
  let list: Active[];
  try { list = active(); } catch { return; }
  for (const entry of list) {
    if (live.has(entry.id)) continue;
    const make = resumers.get(entry.name);
    // Twice is enough: a run that keeps taking the server down with it is stopped rather than tried forever.
    if (!make || entry.restarts >= 2) {
      saveActive(active().filter((a) => a.id !== entry.id));
      withWorkspace(entry.workspace, () => archive({ id: entry.id, kind: entry.kind, status: "error", stage: "Stopped", done: 0, total: 0, log: [], stats: {}, error: make ? "This run was interrupted by restarts three times, so it was stopped. Start it again; finished work is kept." : "The server restarted and this kind of run cannot be picked up. Start it again." }));
      continue;
    }
    saveActive(active().map((a) => (a.id === entry.id ? { ...a, restarts: a.restarts + 1 } : a)));
    withWorkspace(entry.workspace, () => startJob(entry.kind, make(entry.params), entry.on, undefined, entry));
  }
}

/** Every run under way on this server, for the admin's Health page. */
export const liveJobs = () => [...live.values()].map(({ job, workspace }) => ({ id: job.id, kind: job.kind, stage: job.stage, done: job.done, total: job.total, workspace }));

/** True while a run is in progress or queued for the workspace. */
export const busy = (workspace: string, kind?: string) =>
  [...queues.keys()].some((k) => k.startsWith(kind ? `${workspace}\n${laneOf(kind)}` : `${workspace}\n`));

export function bump(job: Job, stat: string, by = 1) {
  job.stats[stat] = (job.stats[stat] ?? 0) + by;
}

// ---------- Sharing between runs ----------
// Several people can have runs going at once. Each account a run works on (a provider lookup, a
// scoring batch, a message to write) takes one slot from a pool shared by the workspace. While only
// one run is active it works at its own pace. As soon as a second is active the pool is capped and
// slots go to whichever run currently holds the fewest, so every run keeps moving at about the same
// rate and a short run is not stuck behind a long one. The cap also keeps the total load on the
// model and provider keys steady however many runs are going.
const inRun = new AsyncLocalStorage<{ jobId: string; workspace: string }>();
const SLOTS = Math.max(2, Number(process.env.HUB_RUN_SLOTS) || 8);
type Share = { holding: Map<string, number>; waiting: Map<string, (() => void)[]> };
const shares = ((globalThis as unknown as { __hubShares?: Map<string, Share> }).__hubShares ??= new Map());

function hand(share: Share) {
  for (;;) {
    const active = new Set([...share.waiting.keys(), ...share.holding.keys()]);
    const inUse = [...share.holding.values()].reduce((a, b) => a + b, 0);
    if (active.size > 1 && inUse >= SLOTS) return;
    // Next slot: the waiting run that holds the fewest right now.
    const next = [...share.waiting.keys()].sort((a, b) => (share.holding.get(a) ?? 0) - (share.holding.get(b) ?? 0))[0];
    if (!next) return;
    const line = share.waiting.get(next)!;
    const go = line.shift()!;
    if (!line.length) share.waiting.delete(next);
    share.holding.set(next, (share.holding.get(next) ?? 0) + 1);
    go();
  }
}

/** Runs one unit of a run's work when it is this run's turn. Outside a background run it just runs. */
export async function turn<T>(work: () => Promise<T>): Promise<T> {
  const ctx = inRun.getStore();
  if (!ctx) return work();
  let share = shares.get(ctx.workspace);
  if (!share) shares.set(ctx.workspace, (share = { holding: new Map(), waiting: new Map() }));
  const mine = share;
  await new Promise<void>((go) => {
    mine.waiting.set(ctx.jobId, [...(mine.waiting.get(ctx.jobId) ?? []), go]);
    hand(mine);
  });
  try {
    return await work();
  } finally {
    const left = (mine.holding.get(ctx.jobId) ?? 1) - 1;
    if (left > 0) mine.holding.set(ctx.jobId, left);
    else mine.holding.delete(ctx.jobId);
    hand(mine);
  }
}

/** Works through items a few at a time. Inside a background run each item waits its turn among the workspace's runs. */
export async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) { const item = items[next++]; await turn(() => fn(item)); }
    }),
  );
}
