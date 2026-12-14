import crypto from "node:crypto";
import * as store from "./store";
import { PUBLIC_DEMO } from "./session";
import { derivedKey } from "./secrets";
import * as twoFactor from "./twofactor";

// Login. Switched on with HUB_AUTH=1. Accounts are invite-only: the first
// person in (who must know HUB_SETUP_CODE) becomes the admin, and the admin
// invites everyone else, either into their own workspace or into a new one
// for a client. Each workspace has its own lists, templates, campaigns,
// connections and keys.
//
// Roles: "admin" runs the whole hub (people, workspaces). "owner" is the
// first person in a client workspace and manages its connections and keys.
// "member" uses the workspace but cannot change connections.
export const AUTH = process.env.HUB_AUTH === "1" && !PUBLIC_DEMO;
export const AUTH_COOKIE = "hub_auth";
const SYSTEM = "_system"; // accounts live outside any workspace
const DAY = 864e5;

export type Role = "admin" | "owner" | "member";
export type User = { /** Set only while an admin is inside another workspace: their own workspace's id. Never stored. */ home?: string; id: string; email: string; hash: string; workspaceId: string; role: Role; createdAt: string; sessionVersion?: number; guest?: boolean; /** A visitor from the public trial link who has not made an account yet. */ trial?: boolean; twoFactor?: twoFactor.TwoFactor };
export type Workspace = { id: string; name: string; createdAt: string; demo?: boolean; preset?: string; companyUrl?: string; locked?: boolean; /** Opened from the public trial link: its lists are capped until an admin lifts the limits. */ trial?: boolean; /** When someone last used a trial workspace, for clearing out idle ones. */ seenAt?: string };
// A share link lets someone into one demo workspace without an account.
/** The end date of a link that never expires. */
export const NEVER = "9999-12-31T00:00:00.000Z";
export type Share = { id: string; token: string; workspaceId: string; createdAt: string; expiresAt: string; createdBy: string; opens: number; lastOpenedAt?: string };
type Invite = { token: string; email: string; workspaceId: string; role: Role; expiresAt: string; /** Set when the invite brings an archived environment back: the id its owner had. */ restores?: string };
type Reset = { token: string; userId: string; expiresAt: string };
type AuditEntry = { at: string; who: string; workspaceId: string; event: string; detail: string };

const users = () => store.read<User[]>("users", [], SYSTEM);
const workspaces = () => store.read<Workspace[]>("workspaces", [], SYSTEM);
const fresh = <T extends { expiresAt: string }>(list: T[]) => list.filter((i) => Date.parse(i.expiresAt) > Date.now());
const invites = () => fresh(store.read<Invite[]>("invites", [], SYSTEM));
const resets = () => fresh(store.read<Reset[]>("resets", [], SYSTEM));
const shares = () => fresh(store.read<Share[]>("shares", [], SYSTEM));
const saveUsers = (list: User[]) => store.write("users", list, SYSTEM);

// ---------- Audit log ----------

export function audit(user: Pick<User, "email" | "workspaceId"> | null, event: string, detail = "") {
  const log = store.read<AuditEntry[]>("audit", [], SYSTEM);
  log.push({ at: new Date().toISOString(), who: user?.email ?? "-", workspaceId: user?.workspaceId ?? "-", event, detail: detail.slice(0, 200) });
  store.write("audit", log.slice(-1000), SYSTEM);
}

// ---------- Passwords and sessions ----------

function hashPassword(password: string) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString("base64")}:${crypto.scryptSync(password, salt, 64).toString("base64")}`;
}

function checkPassword(password: string, stored: string) {
  const [salt, expected] = stored.split(":").map((part) => Buffer.from(part, "base64"));
  const actual = crypto.scryptSync(password, salt, 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function cleanPassword(password: unknown) {
  const text = String(password ?? "");
  if (text.length < 10) throw new Error("Use a password of at least 10 characters.");
  if (text.length > 200) throw new Error("That password is too long.");
  return text;
}

function cleanEmail(email: unknown) {
  const text = String(email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw new Error("Enter a valid email address.");
  return text;
}

const sign = (payload: string) => crypto.createHmac("sha256", derivedKey("session")).update(payload).digest("base64url");
const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// The cookie carries the user's session version. Changing or resetting a
// password bumps it, which signs out every other device.
//
// By default a sign-in lasts only while the browser is open (and the app signs
// out when its last tab closes, see SessionGuard). "Stay logged in", offered
// only after two-step sign-in, keeps it for 30 days on that device.
export function sessionCookie(user: User, stay = false, into = "") {
  // "in" is the workspace an admin has opened to help its team; without it they are in their own.
  const payload = Buffer.from(JSON.stringify({ uid: user.id, sv: user.sessionVersion ?? 0, exp: Date.now() + (stay ? 30 * DAY : DAY / 2), stay, ...(into ? { in: into } : {}) })).toString("base64url");
  const secure = process.env.NODE_ENV === "production" && process.env.HUB_INSECURE_COOKIES !== "1";
  return { name: AUTH_COOKIE, value: `${payload}.${sign(payload)}`, options: { httpOnly: true, sameSite: "lax" as const, secure, path: "/", ...(stay ? { maxAge: 30 * 86400 } : {}) } };
}

/** Whether this (already verified) cookie is a "stay logged in" one. Guests' links manage their own lifetime. */
export function cookieStays(value?: string) {
  try {
    const data = JSON.parse(Buffer.from((value ?? "").split(".")[0], "base64url").toString());
    return Boolean(data.stay || data.share);
  } catch {
    return false;
  }
}

export function userFromCookie(value?: string): User | null {
  if (!value) return null;
  const [payload, signature] = value.split(".");
  if (!payload || !signature || !same(signature, sign(payload))) return null;
  try {
    const { uid, sv, exp, share, trial, in: into } = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (exp <= Date.now()) return null;
    if (trial) return trialGuest(String(trial), true);
    if (share) return guestOf(shares().find((s) => s.id === share));
    const user = users().find((u) => u.id === uid);
    if (!user || (user.sessionVersion ?? 0) !== sv) return null;
    // An admin who opened another workspace works inside it until they go back. Only an admin, and only a workspace that still exists.
    if (into && into !== user.workspaceId && user.role === "admin" && workspaces().some((w) => w.id === into)) return { ...user, workspaceId: String(into), home: user.workspaceId };
    return user;
  } catch {
    return null;
  }
}

// ---------- The public trial link ----------
//
// One link that can be posted anywhere. Everyone who opens it gets a workspace of their own, tied
// to their browser by a signed cookie, so nothing one visitor connects or uploads is visible to
// another. A trial workspace is blank, takes small lists only, and cannot send until the visitor
// makes an account. Ones nobody made an account in are deleted after sitting idle.
export type Trial = { token: string; enabled: boolean; cap: number; idleDays: number; listCap: number; opens: number };
const TRIAL_DEFAULTS = { enabled: false, cap: 50, idleDays: 14, listCap: 200, opens: 0 };
const trialLink = (): Trial | null => { const t = store.read<Trial | null>("trial-link", null, SYSTEM); return t ? { ...TRIAL_DEFAULTS, ...t } : null; };
const claimed = (workspaceId: string) => users().some((u) => u.workspaceId === workspaceId);

/** The visitor of one trial workspace, or null once the workspace is gone or someone has made an account in it (they then sign in). */
function trialGuest(workspaceId: string, touch = false): User | null {
  const all = workspaces();
  const workspace = all.find((w) => w.id === workspaceId && w.trial);
  if (!workspace || claimed(workspaceId)) return null;
  // Noted at most once an hour, so idle workspaces can be told from ones in use.
  if (touch && (!workspace.seenAt || Date.parse(workspace.seenAt) < Date.now() - 3600_000)) {
    workspace.seenAt = new Date().toISOString();
    store.write("workspaces", all, SYSTEM);
  }
  return { id: `trial_${workspace.id}`, email: "Trial visitor", hash: "", workspaceId: workspace.id, role: "owner", createdAt: workspace.createdAt, guest: true, trial: true };
}

const trialCookie = (workspaceId: string) => {
  const exp = Date.now() + 90 * DAY;
  const payload = Buffer.from(JSON.stringify({ trial: workspaceId, exp })).toString("base64url");
  const secure = process.env.NODE_ENV === "production" && process.env.HUB_INSECURE_COOKIES !== "1";
  return { name: AUTH_COOKIE, value: `${payload}.${sign(payload)}`, options: { httpOnly: true, sameSite: "lax" as const, secure, path: "/", maxAge: 90 * 86400 } };
};

/** Opens the public link: a new private workspace for this visitor, or "full" when the cap is reached, or null when the link is off or wrong. */
export function openTrial(token: string): { cookie: ReturnType<typeof trialCookie> } | "full" | null {
  const link = trialLink();
  if (!link?.enabled || !same(link.token, token)) return null;
  const all = workspaces();
  if (all.filter((w) => w.trial && !claimed(w.id)).length >= link.cap) return "full";
  const now = new Date().toISOString();
  const workspace: Workspace = { id: store.id("ws"), name: `Trial ${now.slice(0, 10)} · ${crypto.randomBytes(2).toString("hex")}`, createdAt: now, trial: true, seenAt: now };
  store.write("workspaces", [...all, workspace], SYSTEM);
  store.write("trial-link", { ...link, opens: link.opens + 1 }, SYSTEM);
  audit({ email: "Trial visitor", workspaceId: workspace.id }, "trial workspace opened", workspace.name);
  return { cookie: trialCookie(workspace.id) };
}

/** The largest list a workspace may upload, or 0 for no limit. Only trial workspaces have one. */
export function listCapOf(workspaceId: string) {
  return workspaces().find((w) => w.id === workspaceId)?.trial ? (trialLink()?.listCap ?? TRIAL_DEFAULTS.listCap) : 0;
}

/** A trial visitor makes an account: they become the owner of the workspace they have been using and sign in with it from then on. */
export function claimTrial(user: User, input: Record<string, unknown>): User {
  derivedKey("session");
  if (!user.trial) throw new Error("You already have an account.");
  const email = cleanEmail(input.email);
  if (users().some((u) => u.email === email) || invites().some((i) => i.email === email)) throw new Error("That email already has an account. Sign in with it instead.");
  const account = addUser(email, cleanPassword(input.password), user.workspaceId, "owner");
  audit(account, "trial account created");
  return account;
}

/** What the admin sees and sets: the link, its limits, and every workspace opened from it. */
export function trialOverview(user: User) {
  requireAdmin(user);
  const link = trialLink();
  return {
    link: link ?? { token: "", ...TRIAL_DEFAULTS },
    workspaces: workspaces().filter((w) => w.trial).map((w) => ({ id: w.id, name: w.name, createdAt: w.createdAt, seenAt: w.seenAt ?? w.createdAt, account: users().find((u) => u.workspaceId === w.id)?.email ?? "" })).sort((a, b) => b.seenAt.localeCompare(a.seenAt)),
    unclaimed: workspaces().filter((w) => w.trial && !claimed(w.id)).length,
  };
}
export function saveTrial(user: User, input: Record<string, unknown>) {
  requireAdmin(user);
  const before = trialLink();
  const n = (v: unknown, fallback: number, min: number, max: number) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Math.min(Math.max(Math.round(Number(v)), min), max) : fallback);
  const next: Trial = {
    token: before?.token && input.newLink !== true ? before.token : crypto.randomBytes(18).toString("base64url"),
    enabled: typeof input.enabled === "boolean" ? input.enabled : before?.enabled ?? true,
    cap: n(input.cap, before?.cap ?? TRIAL_DEFAULTS.cap, 1, 5000), idleDays: n(input.idleDays, before?.idleDays ?? TRIAL_DEFAULTS.idleDays, 1, 365), listCap: n(input.listCap, before?.listCap ?? TRIAL_DEFAULTS.listCap, 10, 100000),
    opens: before?.opens ?? 0,
  };
  store.write("trial-link", next, SYSTEM);
  audit(user, "trial link saved", `${next.enabled ? "on" : "off"}, up to ${next.cap} workspaces, lists up to ${next.listCap}, idle ${next.idleDays} days`);
  return next;
}
/** Makes a trial workspace an ordinary one: no list cap, and it is never cleared for being idle. */
export function liftTrialLimits(user: User, workspaceId: string) {
  requireAdmin(user);
  const all = workspaces();
  const workspace = all.find((w) => w.id === workspaceId && w.trial);
  if (!workspace) throw new Error("That trial workspace no longer exists.");
  delete workspace.trial;
  store.write("workspaces", all, SYSTEM);
  audit(user, "trial limits lifted", workspace.name);
}
/** Removes a trial workspace's record (and anyone's account in it). The caller erases its data. */
export function dropTrialWorkspace(workspaceId: string, by: User | null, why: string) {
  const workspace = workspaces().find((w) => w.id === workspaceId && w.trial);
  if (!workspace) return false;
  store.write("workspaces", workspaces().filter((w) => w.id !== workspaceId), SYSTEM);
  saveUsers(users().filter((u) => u.workspaceId !== workspaceId));
  audit(by, "trial workspace deleted", `${workspace.name} (${why})`);
  return true;
}
/** Trial workspaces nobody made an account in that have sat unused past the idle limit. */
export function idleTrials(): string[] {
  const days = trialLink()?.idleDays ?? TRIAL_DEFAULTS.idleDays;
  return workspaces().filter((w) => w.trial && !claimed(w.id) && Date.parse(w.seenAt ?? w.createdAt) < Date.now() - days * DAY).map((w) => w.id);
}

// ---------- Demo workspaces and share links ----------
//
// A demo workspace is an ordinary workspace the admin sets up for a prospect.
// Its share link signs the visitor in as a guest of that one workspace: no
// account, no password. The link is checked on every request, so revoking it
// or letting it expire locks every visitor out at once.

function guestOf(share?: Share): User | null {
  const workspace = share && workspaces().find((w) => w.id === share.workspaceId && w.demo);
  if (!share || !workspace) return null;
  // A locked demo makes its guests members: they can use what is connected but not change it.
  return { id: `guest_${share.id}`, email: "Shared demo link", hash: "", workspaceId: workspace.id, role: workspace.locked ? "member" : "owner", createdAt: share.createdAt, guest: true };
}

/** Exchanges a share link's token for a guest cookie, or null when the link is gone. */
export function openShare(token: string) {
  const all = shares();
  const share = all.find((s) => same(s.token, token));
  if (!share || !guestOf(share)) return null;
  share.opens = (share.opens ?? 0) + 1;
  share.lastOpenedAt = new Date().toISOString();
  store.write("shares", all, SYSTEM);
  const exp = Math.min(Date.parse(share.expiresAt), Date.now() + 30 * DAY);
  const payload = Buffer.from(JSON.stringify({ share: share.id, exp })).toString("base64url");
  const secure = process.env.NODE_ENV === "production" && process.env.HUB_INSECURE_COOKIES !== "1";
  return { name: AUTH_COOKIE, value: `${payload}.${sign(payload)}`, options: { httpOnly: true, sameSite: "lax" as const, secure, path: "/", maxAge: Math.max(60, Math.round((exp - Date.now()) / 1000)) } };
}

function demoWorkspace(user: User, workspaceId: string) {
  requireAdmin(user);
  const workspace = workspaces().find((w) => w.id === workspaceId && w.demo);
  if (!workspace) throw new Error("That demo workspace no longer exists.");
  return workspace;
}
export { demoWorkspace as getDemoWorkspace };

export function addDemoWorkspace(user: User, input: { name: string; preset: string; companyUrl: string }): Workspace {
  requireAdmin(user);
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new Error("Give the demo a name, usually the company it is for.");
  if (workspaces().some((w) => w.name.toLowerCase() === name.toLowerCase())) throw new Error("A workspace with that name already exists.");
  const workspace: Workspace = { id: store.id("ws"), name, createdAt: new Date().toISOString(), demo: true, preset: input.preset, companyUrl: input.companyUrl };
  store.write("workspaces", [...workspaces(), workspace], SYSTEM);
  audit(user, "demo created", name);
  return workspace;
}

/** Creates the demo's share link, replacing (and so switching off) any earlier one. */
export function setShare(user: User, workspaceId: string, days: unknown): Share {
  const workspace = demoWorkspace(user, workspaceId);
  // "forever" is a link with no end date: it works until an admin switches it off or deletes the demo.
  const forever = days === "forever";
  const life = Math.min(Math.max(Math.round(Number(days)) || 14, 1), 90);
  const share: Share = { id: store.id("shr"), token: crypto.randomBytes(24).toString("base64url"), workspaceId, createdAt: new Date().toISOString(), expiresAt: forever ? NEVER : new Date(Date.now() + life * DAY).toISOString(), createdBy: user.email, opens: 0 };
  store.write("shares", [...shares().filter((s) => s.workspaceId !== workspaceId), share], SYSTEM);
  audit(user, "demo link created", `${workspace.name}, ${forever ? "never expires" : `${life} day(s)`}`);
  return share;
}

export function revokeShare(user: User, workspaceId: string) {
  const workspace = demoWorkspace(user, workspaceId);
  store.write("shares", shares().filter((s) => s.workspaceId !== workspaceId), SYSTEM);
  audit(user, "demo link switched off", workspace.name);
}

/** Locks or unlocks the demo's connections for people who come in through its link. */
export function lockDemo(user: User, workspaceId: string, locked: boolean) {
  const workspace = demoWorkspace(user, workspaceId);
  store.write("workspaces", workspaces().map((w) => (w.id === workspaceId ? { ...w, locked } : w)), SYSTEM);
  audit(user, locked ? "demo connections locked" : "demo connections unlocked", workspace.name);
}

/** Removes the demo's record, link and pending invites. The caller wipes its data. */
export function dropDemoWorkspace(user: User, workspaceId: string) {
  const workspace = demoWorkspace(user, workspaceId);
  if (users().some((u) => u.workspaceId === workspaceId)) throw new Error("People have accounts in this workspace. Remove them first, or keep the workspace.");
  store.write("workspaces", workspaces().filter((w) => w.id !== workspaceId), SYSTEM);
  store.write("shares", shares().filter((s) => s.workspaceId !== workspaceId), SYSTEM);
  store.write("invites", invites().filter((i) => i.workspaceId !== workspaceId), SYSTEM);
  audit(user, "demo deleted", workspace.name);
}

/** Every workspace that can hold data, for background work that spans them. */
/** Each workspace's id and name, for pages that report across workspaces. */
export const workspaceNames = (): [string, string][] => workspaces().map((w) => [w.id, w.name]);
/** Where someone's work is kept. In Ripple a whole team works on one brand, so it is always the workspace itself. */
export const environmentOf = (user: Pick<User, "id" | "workspaceId" | "role" | "guest">) => user.workspaceId;
export const workspaceIds = () => [...new Set(["local", ...workspaces().map((w) => w.id), ...users().filter((u) => workspaces().some((w) => w.id === u.workspaceId)).map(environmentOf)])];

/** Emails of everyone with an account in a workspace, for "whose campaigns" pickers. */
export const membersOf = (workspaceId: string) => users().filter((u) => u.workspaceId === workspaceId).map((u) => u.email);

export const canManage = (user: User) => user.role !== "member";
/** The workspace a person belongs to, which for an admin inside someone else's is not the one they are working in. */
export const homeOf = (user: User) => user.home ?? user.workspaceId;
/** An admin opens another workspace (or, with nothing named, goes back to their own). Both are written to that workspace's activity, where its owner can see them. */
export function visit(admin: User, workspaceId: unknown): { into: string; name: string } {
  if (admin.role !== "admin") throw new Error("Only an admin can do that.");
  const home = homeOf(admin);
  const target = String(workspaceId ?? "").trim();
  if (admin.home) audit({ email: admin.email, workspaceId: admin.workspaceId }, "admin left workspace", "");
  if (!target || target === home) return { into: "", name: workspaces().find((w) => w.id === home)?.name ?? "" };
  const workspace = workspaces().find((w) => w.id === target);
  if (!workspace) throw new Error("That workspace is no longer here.");
  audit({ email: admin.email, workspaceId: workspace.id }, "admin opened workspace", "To help set up or fix something. Everything they change is recorded here.");
  return { into: workspace.id, name: workspace.name };
}
export const publicUser = (user: User) => ({ visiting: user.home ? { home: workspaces().find((w) => w.id === user.home)?.name ?? "your workspace" } : null, id: user.id, email: user.email, role: user.role, guest: Boolean(user.guest), trial: Boolean(user.trial), canManage: canManage(user), twoFactor: twoFactor.describe(user.twoFactor), workspace: workspaces().find((w) => w.id === user.workspaceId) ?? null });

export function needsSetup() {
  return users().length === 0;
}

function addWorkspace(name: string): Workspace {
  const workspace = { id: store.id("ws"), name: name.trim().slice(0, 80) || "Workspace", createdAt: new Date().toISOString() };
  store.write("workspaces", [...workspaces(), workspace], SYSTEM);
  return workspace;
}

function addUser(email: string, password: string, workspaceId: string, role: Role, kept?: string): User {
  if (users().some((u) => u.email === email)) throw new Error("That email already has an account.");
  const restored = Boolean(kept) && !users().some((u) => u.id === kept);
  const id = restored ? kept! : store.id("usr");
  const user: User = { id, email, hash: hashPassword(password), workspaceId, role, createdAt: new Date().toISOString(), // A restored id starts on a fresh session number, so a sign-in from before the removal stays dead.
    sessionVersion: restored ? Math.floor(Date.now() / 1000) : 0 };
  saveUsers([...users(), user]);
  return user;
}

function setPassword(userId: string, password: string): User {
  const all = users();
  const user = all.find((u) => u.id === userId);
  if (!user) throw new Error("That account no longer exists.");
  user.hash = hashPassword(password);
  user.sessionVersion = (user.sessionVersion ?? 0) + 1;
  saveUsers(all);
  return user;
}

export function setup(input: Record<string, unknown>): User {
  derivedKey("session");
  if (!needsSetup()) throw new Error("This hub is already set up. Sign in instead.");
  const code = process.env.HUB_SETUP_CODE;
  if (!code) throw new Error("Set HUB_SETUP_CODE on the server before creating the first account.");
  if (!same(String(input.code ?? ""), code)) throw new Error("That setup code is not right.");
  const email = cleanEmail(input.email);
  const password = cleanPassword(input.password);
  // The admin takes over the "local" workspace so data created before login was switched on is kept.
  store.write("workspaces", [{ id: "local", name: String(input.workspace ?? "").trim().slice(0, 80) || "My workspace", createdAt: new Date().toISOString() }], SYSTEM);
  const user = addUser(email, password, "local", "admin");
  audit(user, "setup", "Created the admin account");
  return user;
}

// Slow down password guessing: 8 tries per email+address per 10 minutes.
const attempts = new Map<string, { count: number; resetAt: number }>();
export function login(input: Record<string, unknown>, address: string): User {
  derivedKey("session");
  const email = String(input.email ?? "").trim().toLowerCase();
  const key = `${email}|${address}`;
  const entry = attempts.get(key);
  if (entry && entry.resetAt > Date.now() && entry.count >= 8) throw new Error("Too many attempts. Wait ten minutes and try again.");
  const user = users().find((u) => u.email === email);
  if (!user || !checkPassword(String(input.password ?? ""), user.hash)) {
    const next = entry && entry.resetAt > Date.now() ? { ...entry, count: entry.count + 1 } : { count: 1, resetAt: Date.now() + 10 * 60_000 };
    attempts.set(key, next);
    if (next.count === 8) audit(user ?? null, "sign-in blocked", `8 wrong passwords for ${email} from ${address}`);
    throw new Error("Email or password is not right.");
  }
  attempts.delete(key);
  audit(user, "sign-in");
  return user;
}

// ---------- Two-step sign-in ----------

const byId = (id: string) => users().find((u) => u.id === id);

/** After the password was right: either the person is in, or a code is needed first. */
export async function afterPassword(user: User) {
  return user.twoFactor ? twoFactor.startLogin(user) : null;
}

export function finishTwoStep(input: Record<string, unknown>): User {
  const { userId, usedBackup } = twoFactor.finishLogin(String(input.ticket ?? ""), input.code, byId);
  const all = users();
  const user = all.find((u) => u.id === userId)!;
  if (usedBackup) {
    user.twoFactor!.backup = user.twoFactor!.backup.filter((b) => b !== usedBackup);
    saveUsers(all);
    audit(user, "backup code used", `${user.twoFactor!.backup.length} left`);
  }
  audit(user, "sign-in", "two-step");
  return user;
}

export const resendTwoStep = (ticket: unknown) => twoFactor.resendLogin(String(ticket ?? ""), byId);

export function startTwoFactor(user: User, input: Record<string, unknown>) {
  if (user.guest) throw new Error("A shared demo link has no account to protect.");
  return twoFactor.startSetup(user, input);
}

export function confirmTwoFactor(user: User, code: unknown) {
  const done = twoFactor.finishSetup(user, code);
  const all = users();
  all.find((u) => u.id === user.id)!.twoFactor = done.twoFactor;
  saveUsers(all);
  audit(user, "two-step sign-in switched on", done.twoFactor.method);
  return { ...twoFactor.describe(done.twoFactor), backupCodes: done.backupCodes };
}

export function stopTwoFactor(user: User, password: unknown): User {
  if (!checkPassword(String(password ?? ""), user.hash)) throw new Error("Your password is not right.");
  const all = users();
  const me = all.find((u) => u.id === user.id)!;
  delete me.twoFactor;
  // Other devices that were kept signed in are signed out.
  me.sessionVersion = (me.sessionVersion ?? 0) + 1;
  saveUsers(all);
  audit(user, "two-step sign-in switched off");
  return me;
}

/** For someone who lost their phone and their backup codes: an admin switches it off for them. */
export function adminStopTwoFactor(admin: User, userId: string) {
  if (userId === admin.id) throw new Error("Switch off your own two-step sign-in from the Account page.");
  managed(admin, userId);
  const all = users();
  const target = all.find((u) => u.id === userId);
  if (!target) throw new Error("That account no longer exists.");
  delete target.twoFactor;
  target.sessionVersion = (target.sessionVersion ?? 0) + 1;
  saveUsers(all);
  audit(admin, admin.role === "admin" ? "two-step sign-in switched off by admin" : "two-step sign-in switched off by owner", target.email);
}

export function changePassword(user: User, input: Record<string, unknown>): User {
  if (user.guest) throw new Error("A shared demo link has no password.");
  if (!checkPassword(String(input.current ?? ""), user.hash)) throw new Error("Your current password is not right.");
  const updated = setPassword(user.id, cleanPassword(input.password));
  audit(updated, "password changed", "Other devices were signed out");
  return updated;
}

// Changing the email someone signs in with. A person changes their own with
// their password; an admin can change anyone's. Other devices are signed out.
function setEmail(userId: string, emailInput: unknown): User {
  const email = cleanEmail(emailInput);
  const all = users();
  const target = all.find((u) => u.id === userId);
  if (!target) throw new Error("That account no longer exists.");
  if (all.some((u) => u.email === email && u.id !== userId)) throw new Error("That email already has an account.");
  target.email = email;
  target.sessionVersion = (target.sessionVersion ?? 0) + 1;
  saveUsers(all);
  // Links sent to the old address must stop working.
  store.write("resets", resets().filter((r) => r.userId !== userId), SYSTEM);
  return target;
}

export function changeEmail(user: User, input: Record<string, unknown>): User {
  if (user.guest) throw new Error("A shared demo link has no account to change.");
  if (!checkPassword(String(input.current ?? ""), user.hash)) throw new Error("Your current password is not right.");
  const before = user.email;
  const updated = setEmail(user.id, input.email);
  audit(updated, "email changed", `from ${before}`);
  return updated;
}

export function adminChangeEmail(admin: User, userId: string, emailInput: unknown) {
  if (userId === admin.id) throw new Error("Change your own email from the Account page.");
  const before = managed(admin, userId).email;
  const updated = setEmail(userId, emailInput);
  audit(admin, admin.role === "admin" ? "email changed by admin" : "email changed by owner", `${before} to ${updated.email}`);
  return { id: updated.id, email: updated.email };
}

// ---------- Admin: people, invites, resets ----------

function requireAdmin(user: User) {
  if (user.role !== "admin") throw new Error("Only an admin can do that.");
}

// Who may manage people. The admin runs the whole hub. The owner of a
// workspace runs their own team: they see, invite and remove people in that
// workspace only, and never see or touch an admin. People on a shared demo
// link are never managers, whatever role the link gives them.
function requireManager(user: User) {
  if (user.guest || (user.role !== "admin" && user.role !== "owner")) throw new Error("Only an admin or the workspace owner can do that.");
}
/** The account a manager is acting on. Throws unless it is theirs to manage. */
function managed(user: User, userId: string): User {
  requireManager(user);
  const target = users().find((u) => u.id === userId);
  if (!target || (user.role !== "admin" && (target.workspaceId !== user.workspaceId || target.role === "admin"))) throw new Error("That account no longer exists.");
  return target;
}

/** An admin makes someone the owner of their workspace, or an ordinary member of it. */
export function setRole(admin: User, userId: string, roleInput: unknown) {
  if (admin.role !== "admin") throw new Error("Only an admin can change roles.");
  if (userId === admin.id) throw new Error("You can't change your own role.");
  const role = roleInput === "owner" ? "owner" : roleInput === "member" ? "member" : null;
  if (!role) throw new Error("A role is owner or member.");
  const all = users();
  const target = all.find((u) => u.id === userId);
  if (!target) throw new Error("That account no longer exists.");
  if (target.role === "admin") throw new Error("An admin's role can't be changed here.");
  if (target.role === role) return { id: target.id, role };
  saveUsers(all.map((u) => (u.id === userId ? { ...u, role } : u)));
  audit(admin, "role changed", `${target.email}: ${target.role} to ${role}`);
  return { id: target.id, role };
}

/**
 * Deletes a workspace for good: its record, everyone's account in it, its invites and links. Only
 * an admin can, never their own workspace, and only after typing "Delete <name>" exactly. The
 * caller erases its data.
 */
export function deleteWorkspace(admin: User, workspaceId: string, typed: unknown) {
  if (admin.role !== "admin") throw new Error("Only an admin can delete a workspace.");
  if (workspaceId === admin.workspaceId || workspaceId === homeOf(admin) || workspaceId === "local") throw new Error("You can't delete the workspace you are in.");
  const workspace = workspaces().find((w) => w.id === workspaceId);
  if (!workspace) throw new Error("That workspace no longer exists.");
  if (String(typed ?? "").trim() !== `Delete ${workspace.name}`) throw new Error(`Type "Delete ${workspace.name}" exactly to delete it.`);
  if (users().some((u) => u.workspaceId === workspaceId && u.role === "admin")) throw new Error("An admin's account is in that workspace, so it can't be deleted.");
  const people = users().filter((u) => u.workspaceId === workspaceId);
  store.write("workspaces", workspaces().filter((w) => w.id !== workspaceId), SYSTEM);
  saveUsers(users().filter((u) => u.workspaceId !== workspaceId));
  store.write("invites", invites().filter((i) => i.workspaceId !== workspaceId), SYSTEM);
  store.write("shares", shares().filter((s) => s.workspaceId !== workspaceId), SYSTEM);
  // Its name is kept so the activity log can still say which workspace an old entry was about.
  store.write("former-workspaces", { ...store.read<Record<string, string>>("former-workspaces", {}, SYSTEM), [workspaceId]: workspace.name }, SYSTEM);
  audit(admin, "workspace deleted", `${workspace.name} (${people.length} account${people.length === 1 ? "" : "s"}: ${people.map((u) => u.email).join(", ") || "none"})`);
  return { name: workspace.name, people: people.length };
}

/** Renames a workspace. An admin can rename any; an owner, their own. */
export function renameWorkspace(user: User, workspaceId: string, nameInput: unknown) {
  requireManager(user);
  if (user.role !== "admin" && workspaceId !== user.workspaceId) throw new Error("You can only rename your own workspace.");
  const name = String(nameInput ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) throw new Error("Give the workspace a name.");
  const all = workspaces();
  const found = all.find((w) => w.id === workspaceId);
  if (!found && !users().some((u) => u.workspaceId === workspaceId)) throw new Error("That workspace no longer exists.");
  const before = found?.name ?? workspaceId;
  store.write("workspaces", found ? all.map((w) => (w.id === workspaceId ? { ...w, name } : w)) : [...all, { id: workspaceId, name, createdAt: new Date().toISOString() }], SYSTEM);
  audit(user, "workspace renamed", `${before} to ${name}`);
  return { id: workspaceId, name };
}

export function team(user: User) {
  requireManager(user);
  const all = workspaces();
  const former = store.read<Record<string, string>>("former-workspaces", {}, SYSTEM);
  const name = (id: string) => all.find((w) => w.id === id)?.name ?? (former[id] ? `${former[id]} (deleted)` : id);
  const admin = user.role === "admin";
  const mine = <T extends { workspaceId: string }>(list: T[]) => (admin ? list : list.filter((x) => x.workspaceId === user.workspaceId));
  const people = mine(users()).filter((u) => admin || u.role !== "admin");
  const adminEmails = new Set(users().filter((u) => u.role === "admin").map((u) => u.email));
  const log = store.read<AuditEntry[]>("audit", [], SYSTEM);
  // Entries an admin made while inside this workspace: everything between "opened" and "left", per admin.
  const visits = new Set<AuditEntry>();
  if (!admin) {
    const inside = new Set<string>();
    for (const a of log) {
      if (a.workspaceId !== user.workspaceId) continue;
      if (a.event === "admin opened workspace") inside.add(a.who);
      if (inside.has(a.who)) visits.add(a);
      if (a.event === "admin left workspace") inside.delete(a.who);
    }
  }
  return {
    admin,
    workspaces: admin ? all : [{ id: user.workspaceId, name: name(user.workspaceId) }],
    // Every workspace with who is in it, for the admin's overview.
    overview: (admin ? all : all.filter((w) => w.id === user.workspaceId)).map((w) => {
      const inside = users().filter((u) => u.workspaceId === w.id);
      return { id: w.id, name: w.name, createdAt: w.createdAt, kind: w.demo ? "demo" : w.trial ? "trial" : "", people: inside.length, owners: inside.filter((u) => u.role === "owner" || u.role === "admin").map((u) => u.email), invites: invites().filter((i) => i.workspaceId === w.id).length, yours: w.id === homeOf(user), open: w.id === user.workspaceId && Boolean(user.home) };
    }),
    demos: !admin ? [] : all.filter((w) => w.demo).map((w) => {
      const share = shares().find((s) => s.workspaceId === w.id);
      return { id: w.id, name: w.name, preset: w.preset ?? "blank", locked: Boolean(w.locked), createdAt: w.createdAt, people: users().filter((u) => u.workspaceId === w.id).length, link: share ? { token: share.token, expiresAt: share.expiresAt, opens: share.opens ?? 0, lastOpenedAt: share.lastOpenedAt ?? null } : null };
    }),
    archived: mine(archived()).map((a) => ({ id: a.id, email: a.email, workspace: name(a.workspaceId), workspaceId: a.workspaceId, removedAt: a.removedAt, removedBy: a.removedBy, invited: invites().find((i) => i.restores && `${i.workspaceId}~${i.restores}` === a.id)?.email ?? "", lists: count(a.id, "datasets"), buckets: count(a.id, "buckets"), templates: count(a.id, "templates"), chats: count(a.id, "conversations") })),
    users: people.map((u) => ({ id: u.id, email: u.email, role: u.role, workspace: name(u.workspaceId), workspaceId: u.workspaceId, you: u.id === user.id, twoFactor: u.twoFactor?.method ?? null })),
    invites: mine(invites()).map((i) => ({ token: i.token, email: i.email, role: i.role, workspace: name(i.workspaceId), expiresAt: i.expiresAt })),
    // A workspace's own people do not see the admin's routine entries, but they do see when an admin came in and what was changed while there.
    audit: (admin ? log : log.filter((a) => a.workspaceId === user.workspaceId && (!adminEmails.has(a.who) || visits.has(a)))).slice(-500).reverse().map((a) => ({ ...a, workspace: name(a.workspaceId) })),
  };
}

export function invite(user: User, input: Record<string, unknown>) {
  requireManager(user);
  const admin = user.role === "admin";
  const email = cleanEmail(input.email);
  // Said the same way for an owner whether the address is on their team or someone else's.
  if (users().some((u) => u.email === email)) throw new Error("That email already has an account.");
  // An owner invites into their own workspace only; only the admin picks or creates one.
  const newName = admin ? String(input.newWorkspace ?? "").trim() : "";
  const workspaceId = newName ? addWorkspace(newName).id : admin ? String(input.workspaceId || user.workspaceId) : user.workspaceId;
  const workspace = workspaces().find((w) => w.id === workspaceId);
  if (!workspace) throw new Error("That workspace does not exist.");
  // The first person in a client workspace owns it; later invitees default to member.
  const firstIn = !users().some((u) => u.workspaceId === workspaceId);
  const role: Role = firstIn || input.role === "owner" ? "owner" : "member";
  const entry: Invite = { token: crypto.randomBytes(24).toString("base64url"), email, workspaceId, role, expiresAt: new Date(Date.now() + 7 * DAY).toISOString() };
  // An invite waiting in another workspace is not an owner's to replace.
  const waiting = invites().find((i) => i.email === email);
  if (waiting && !admin && waiting.workspaceId !== user.workspaceId) throw new Error("That email already has an account.");
  store.write("invites", [...invites().filter((i) => i.email !== email), entry], SYSTEM);
  audit(user, "invite created", `${email} as ${role} of ${workspace.name}`);
  return { token: entry.token, email, role, expiresAt: entry.expiresAt, workspace: workspace.name };
}

export function inviteInfo(token: string) {
  const found = invites().find((i) => i.token === token);
  if (!found) throw new Error("This invite link has expired or was already used. Ask for a new one.");
  return { email: found.email, workspace: workspaces().find((w) => w.id === found.workspaceId)?.name ?? "" };
}

export function acceptInvite(input: Record<string, unknown>): User {
  derivedKey("session");
  const found = invites().find((i) => i.token === String(input.token ?? ""));
  if (!found) throw new Error("This invite link has expired or was already used. Ask for a new one.");
  // An invite that restores an archived environment gives the person back the id it is kept under, so they land in it.
  const back = found.restores ? archived().find((a) => a.id === `${found.workspaceId}~${found.restores}`) : undefined;
  const user = addUser(found.email, cleanPassword(input.password), found.workspaceId, found.role, back ? found.restores : undefined);
  store.write("invites", invites().filter((i) => i.token !== found.token), SYSTEM);
  if (back && environmentOf(user) === back.id) store.write("archived-environments", archived().filter((a) => a.id !== back.id), SYSTEM);
  audit(user, back ? "invite accepted, environment restored" : "invite accepted");
  return user;
}

export function revokeInvite(user: User, token: string) {
  requireManager(user);
  store.write("invites", invites().filter((i) => i.token !== token || (user.role !== "admin" && i.workspaceId !== user.workspaceId)), SYSTEM);
}

export function removeUser(user: User, userId: string) {
  requireManager(user);
  if (userId === user.id) throw new Error("You can't remove your own account.");
  const target = managed(user, userId);
  saveUsers(users().filter((u) => u.id !== userId));
  audit(user, "user removed", target.email);
  // Their posts, drafts and uploads stay: in Ripple everything belongs to the workspace, not to the person.
}

// ---------- Environments of people who were removed ----------
type Archived = { id: string; email: string; workspaceId: string; removedAt: string; removedBy: string };
const archived = () => store.read<Archived[]>("archived-environments", [], SYSTEM);
const count = (environment: string, name: string) => { const list = store.read<unknown>(name, [], environment); return Array.isArray(list) ? list.length : 0; };

/** Takes an archived environment off the list for good. The caller then wipes what it held. */
export function dropArchived(user: User, environment: string) {
  requireManager(user);
  const found = archived().find((a) => a.id === environment && (user.role === "admin" || a.workspaceId === user.workspaceId));
  if (!found) throw new Error("That archived environment no longer exists.");
  store.write("archived-environments", archived().filter((a) => a.id !== environment), SYSTEM);
  // A restore invite for it has nothing left to restore.
  store.write("invites", invites().filter((i) => !(i.restores && `${i.workspaceId}~${i.restores}` === environment)), SYSTEM);
  audit(user, "archived environment deleted", found.email);
  return found;
}

/** Invites the person back into the environment they left. It stays archived until they accept; emailInput sends it to a different address. */
export function restoreArchived(user: User, environment: string, emailInput?: unknown) {
  requireManager(user);
  const found = archived().find((a) => a.id === environment && (user.role === "admin" || a.workspaceId === user.workspaceId));
  if (!found) throw new Error("That archived environment no longer exists.");
  const workspace = workspaces().find((w) => w.id === found.workspaceId);
  if (!workspace) throw new Error("The workspace it belonged to no longer exists.");
  const email = String(emailInput ?? "").trim() ? cleanEmail(emailInput) : found.email;
  if (users().some((u) => u.email === email)) throw new Error(`${email} already has an account, so their old environment can't be handed back to them. Remove that account first, or give another email.`);
  const entry: Invite = { token: crypto.randomBytes(24).toString("base64url"), email, workspaceId: found.workspaceId, role: "member", expiresAt: new Date(Date.now() + 7 * DAY).toISOString(), restores: environment.split("~")[1] };
  store.write("invites", [...invites().filter((i) => i.email !== email && !(i.restores && `${i.workspaceId}~${i.restores}` === environment)), entry], SYSTEM);
  audit(user, "archived environment restore invited", `${found.email}${email === found.email ? "" : ` to ${email}`}`);
  return { token: entry.token, email, role: entry.role, expiresAt: entry.expiresAt, workspace: workspace.name };
}

// A one-time link a manager hands to someone who forgot their password.
export function createReset(user: User, userId: string) {
  const target = managed(user, userId);
  if (userId === user.id) throw new Error("Change your own password from the Account page.");
  const entry: Reset = { token: crypto.randomBytes(24).toString("base64url"), userId, expiresAt: new Date(Date.now() + DAY).toISOString() };
  store.write("resets", [...resets().filter((r) => r.userId !== userId), entry], SYSTEM);
  audit(user, "reset link created", target.email);
  return { token: entry.token, email: target.email, expiresAt: entry.expiresAt };
}

// Self-serve "forgot my password". Answers the same way whether or not the
// email has an account, so it can't be used to find out who has one. Limited
// to 3 requests an hour per email and per address. Returns the link details
// for the caller to email; the caller never tells the requester which case it was.
const resetAsks = new Map<string, { count: number; resetAt: number }>();
export function requestReset(emailInput: unknown, address: string) {
  const email = String(emailInput ?? "").trim().toLowerCase();
  const now = Date.now();
  for (const key of [`e:${email}`, `a:${address}`]) {
    const entry = resetAsks.get(key);
    if (entry && entry.resetAt > now && entry.count >= (key.startsWith("a:") ? 10 : 3)) return null;
    resetAsks.set(key, entry && entry.resetAt > now ? { ...entry, count: entry.count + 1 } : { count: 1, resetAt: now + 3600_000 });
  }
  if (resetAsks.size > 5000) for (const [k, v] of resetAsks) if (v.resetAt < now) resetAsks.delete(k);
  const target = users().find((u) => u.email === email);
  if (!target) return null;
  const entry: Reset = { token: crypto.randomBytes(24).toString("base64url"), userId: target.id, expiresAt: new Date(now + 3600_000).toISOString() };
  store.write("resets", [...resets().filter((r) => r.userId !== target.id), entry], SYSTEM);
  audit(target, "password reset requested", `from ${address}`);
  return { token: entry.token, email: target.email };
}

export function resetInfo(token: string) {
  const found = resets().find((r) => r.token === token);
  const user = found && users().find((u) => u.id === found.userId);
  if (!user) throw new Error("This reset link has expired or was already used. Ask your admin for a new one.");
  return { email: user.email };
}

export function useReset(input: Record<string, unknown>): User {
  const found = resets().find((r) => r.token === String(input.token ?? ""));
  if (!found) throw new Error("This reset link has expired or was already used. Ask your admin for a new one.");
  const user = setPassword(found.userId, cleanPassword(input.password));
  store.write("resets", resets().filter((r) => r.token !== found.token), SYSTEM);
  audit(user, "password reset", "Used a reset link");
  return user;
}
