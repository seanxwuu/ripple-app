import * as auth from "./auth";
import * as store from "./store";
import { withWorkspace } from "./session";
import { busy } from "./jobs";
import { saveBrand } from "./brand";
import { purgeMedia } from "./media";
import { purgeDocuments } from "./documents";

// Demo workspaces: one per prospect, set up by the admin and opened through a
// share link (see auth.ts). Everything here is admin-only; the checks live in
// the auth functions each step calls. A demo starts empty apart from its
// brand name: there is no sample data, so nothing in it can be mistaken for
// real results.

const PRESETS = [{ id: "blank", label: "Empty workspace", summary: "A clean workspace with nothing in it. The visitor connects their own accounts and tools; nothing is shared with yours." }];
export const presets = () => PRESETS;

function seed(workspaceId: string, name: string) {
  withWorkspace(workspaceId, () => void saveBrand({ name }));
}

export function createDemo(user: auth.User, input: Record<string, unknown>) {
  const workspace = auth.addDemoWorkspace(user, { name: String(input.name ?? ""), preset: "blank", companyUrl: "" });
  seed(workspace.id, workspace.name);
  const share = auth.setShare(user, workspace.id, input.days);
  return { id: workspace.id, name: workspace.name, token: share.token, expiresAt: share.expiresAt };
}

function idle(workspaceId: string) {
  if (busy(workspaceId)) throw new Error("That workspace has a run in progress. Try again when it finishes.");
}

/** Erases everything a workspace stored: its documents, uploads and saved keys. */
export function eraseWorkspace(workspaceId: string) {
  store.purge(workspaceId);
  purgeMedia(workspaceId);
  purgeDocuments(workspaceId);
}

/** Wipes the demo (posts, library, connections, keys). The link keeps working. */
export function resetDemo(user: auth.User, workspaceId: string) {
  const workspace = auth.getDemoWorkspace(user, workspaceId);
  idle(workspaceId);
  eraseWorkspace(workspaceId);
  seed(workspaceId, workspace.name);
  auth.audit(user, "demo reset", workspace.name);
}

export function deleteDemo(user: auth.User, workspaceId: string) {
  auth.getDemoWorkspace(user, workspaceId);
  idle(workspaceId);
  auth.dropDemoWorkspace(user, workspaceId);
  eraseWorkspace(workspaceId);
}

// ---------- Trial workspaces (the public link) ----------

/** An admin deletes one trial workspace and everything in it. */
export function deleteTrial(user: auth.User, workspaceId: string) {
  if (user.role !== "admin") throw new Error("Only an admin can do that.");
  idle(workspaceId);
  if (!auth.dropTrialWorkspace(workspaceId, user, "by an admin")) throw new Error("That trial workspace no longer exists.");
  eraseWorkspace(workspaceId);
}

/** Clears out trial workspaces left idle. Checked every few hours. */
export function sweepTrials() {
  let removed = 0;
  for (const id of auth.idleTrials()) {
    if (busy(id)) continue;
    if (auth.dropTrialWorkspace(id, null, "left idle")) { eraseWorkspace(id); removed++; }
  }
  return removed;
}
const timers = globalThis as unknown as { __hubTrialSweep?: ReturnType<typeof setInterval> };
export function ensureTrialSweep() {
  if (timers.__hubTrialSweep || !auth.AUTH) return;
  timers.__hubTrialSweep = setInterval(() => { try { sweepTrials(); } catch {} }, 6 * 3600_000);
  timers.__hubTrialSweep.unref?.();
  setTimeout(() => { try { sweepTrials(); } catch {} }, 60_000).unref?.();
}
