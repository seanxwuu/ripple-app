import crypto from "node:crypto";
import QRCode from "qrcode";
import * as store from "./store";
import { derivedKey } from "./secrets";
import { openSecret, sealSecret } from "./connections";
import { mailReady, sendMail } from "./mailer";

// Two-step sign-in. After the password, a person proves they hold a second
// thing: an authenticator app (a code that changes every 30 seconds), their
// phone (a code by text message), or their email inbox (a code by email).
// Backup codes, shown once when it is switched on, work if that thing is lost.
const SYSTEM = "_system";
export type Method = "totp" | "sms" | "email";
export type TwoFactor = { method: Method; secret?: string; phone?: string; enabledAt: string; backup: string[] };

// ---------- Authenticator app (RFC 6238) ----------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const newSecret = () => [...crypto.randomBytes(32)].map((b) => B32[b % 32]).join("");
function base32Bytes(secret: string) {
  let bits = "";
  for (const ch of secret.toUpperCase().replace(/[^A-Z2-7]/g, "")) bits += B32.indexOf(ch).toString(2).padStart(5, "0");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}
export function totp(secret: string, at = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = crypto.createHmac("sha1", base32Bytes(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** Accepts the current code and the ones just before and after, for clocks that are a little off. */
const totpOk = (secret: string, code: string) => [-1, 0, 1].some((step) => same(totp(secret, Date.now() + step * 30_000), code));

// ---------- Text messages (Twilio), set up once by the admin ----------
type Sms = { accountSid: string; authToken: string; from: string; updatedAt: string };
const sms = () => store.read<Sms | null>("sms", null, SYSTEM);
export const smsReady = () => Boolean(sms()?.accountSid && sms()?.from && openSecret(sms()!.authToken));
export const smsSettings = () => ({ accountSid: sms()?.accountSid ?? "", from: sms()?.from ?? "", hasToken: Boolean(sms()?.authToken), ready: smsReady() });
export function cleanPhone(value: unknown) {
  const phone = String(value ?? "").replace(/[\s().-]/g, "");
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error("Enter the number with its country code, like +14155550123.");
  return phone;
}
export function saveSms(input: Record<string, unknown>) {
  const current = sms();
  const accountSid = String(input.accountSid ?? "").trim();
  const token = String(input.authToken ?? "").trim();
  if (!/^AC[0-9a-f]{32}$/i.test(accountSid)) throw new Error("The Account SID starts with AC and is 34 characters. It is on the Twilio console's first page.");
  if (!token && !current?.authToken) throw new Error("Paste the Twilio auth token.");
  store.write("sms", { accountSid, authToken: token ? sealSecret(token) : current!.authToken, from: cleanPhone(input.from), updatedAt: new Date().toISOString() } satisfies Sms, SYSTEM);
  return smsSettings();
}
export const clearSms = () => store.remove("sms", SYSTEM);
export async function sendSms(to: string, body: string) {
  const s = sms();
  if (!s || !smsReady()) throw new Error("Text messages are not set up on this hub.");
  const base = (process.env.TWILIO_API_BASE || "https://api.twilio.com").replace(/\/+$/, "");
  const res = await fetch(`${base}/2010-04-01/Accounts/${s.accountSid}/Messages.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${s.accountSid}:${openSecret(s.authToken)}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ To: to, From: s.from, Body: body }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const detail = await res.json().then((d) => d?.message).catch(() => "");
    throw new Error(`The text message could not be sent (${res.status})${detail ? `: ${detail}` : ""}.`);
  }
}

/** Which methods this hub can offer right now. */
export const methodsOffered = (): Method[] => ["totp", ...(smsReady() ? (["sms"] as Method[]) : []), ...(mailReady() ? (["email"] as Method[]) : [])];

// ---------- One-time codes ----------
const digest = (text: string) => crypto.createHmac("sha256", derivedKey("session")).update(text).digest("hex");
const sixDigits = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
const maskPhone = (phone: string) => `${phone.slice(0, 3)}••••${phone.slice(-2)}`;
const maskEmail = (email: string) => email.replace(/^(.).*(@.*)$/, "$1•••$2");

async function deliver(method: Method, to: { email: string; phone?: string }, code: string) {
  if (method === "sms") return sendSms(to.phone!, `${code} is your Ripple sign-in code. It expires in 10 minutes.`);
  return sendMail({ to: to.email, subject: `${code} is your Ripple sign-in code`, text: `Your sign-in code is ${code}\n\nIt expires in 10 minutes. If you did not try to sign in, change your password: someone else knows it.` });
}

// A pending step: waiting for the code after a correct password, or for the
// first code while switching two-step sign-in on. Kept on the server; the
// browser only holds the random ticket.
type Pending = { ticket: string; userId: string; purpose: "login" | "setup"; method: Method; code?: string; secret?: string; phone?: string; tries: number; sends: number; expiresAt: number };
const TEN_MIN = 10 * 60_000;
const pendings = () => store.read<Pending[]>("two-step", [], SYSTEM).filter((p) => p.expiresAt > Date.now());
const savePendings = (list: Pending[]) => store.write("two-step", list.slice(-500), SYSTEM);
const withoutUser = (userId: string, purpose: Pending["purpose"]) => pendings().filter((p) => !(p.userId === userId && p.purpose === purpose));

type Person = { id: string; email: string; twoFactor?: TwoFactor };

/** After a correct password: sends the code if one is needed and returns what the sign-in screen shows. */
export async function startLogin(user: Person) {
  const tf = user.twoFactor!;
  const code = tf.method === "totp" ? undefined : sixDigits();
  const pending: Pending = { ticket: crypto.randomBytes(24).toString("base64url"), userId: user.id, purpose: "login", method: tf.method, code: code && digest(code), tries: 0, sends: 1, expiresAt: Date.now() + TEN_MIN };
  if (code) await deliver(tf.method, { email: user.email, phone: tf.phone }, code);
  savePendings([...withoutUser(user.id, "login"), pending]);
  return { needsCode: true as const, ticket: pending.ticket, method: tf.method, sentTo: tf.method === "sms" ? maskPhone(tf.phone!) : tf.method === "email" ? maskEmail(user.email) : "" };
}

export async function resendLogin(ticket: string, find: (id: string) => Person | undefined) {
  const list = pendings();
  const p = list.find((x) => x.ticket === ticket && x.purpose === "login");
  const user = p && find(p.userId);
  if (!p || !user?.twoFactor || p.method === "totp") throw new Error("That sign-in has expired. Start again.");
  if (p.sends >= 3) throw new Error("That is the limit for new codes. Start the sign-in again in a few minutes.");
  const code = sixDigits();
  await deliver(p.method, { email: user.email, phone: user.twoFactor.phone }, code);
  p.code = digest(code);
  p.sends++;
  p.tries = 0;
  savePendings(list);
}

/**
 * Checks the code for a waiting sign-in. Returns the user id when right, and
 * which backup code was used, if one was, so it can be crossed off.
 */
export function finishLogin(ticket: string, codeInput: unknown, find: (id: string) => Person | undefined): { userId: string; usedBackup?: string } {
  const list = pendings();
  const p = list.find((x) => x.ticket === String(ticket) && x.purpose === "login");
  const user = p && find(p.userId);
  if (!p || !user?.twoFactor) throw new Error("That sign-in has expired. Start again.");
  const code = String(codeInput ?? "").replace(/[\s-]/g, "").toLowerCase();
  p.tries++;
  const backup = user.twoFactor.backup.find((b) => same(b, digest(code)));
  const ok = /^\d{6}$/.test(code) && (p.method === "totp" ? totpOk(openSecret(user.twoFactor.secret ?? "") ?? "", code) : Boolean(p.code) && same(p.code!, digest(code)));
  if (!ok && !backup) {
    savePendings(p.tries >= 5 ? list.filter((x) => x !== p) : list);
    throw new Error(p.tries >= 5 ? "Too many wrong codes. Start the sign-in again." : "That code is not right.");
  }
  savePendings(list.filter((x) => x !== p));
  return { userId: user.id, usedBackup: !ok ? backup : undefined };
}

// ---------- Switching it on ----------

/** First step of switching on: shows the QR code, or sends a code to the phone or inbox. */
export async function startSetup(user: Person, input: Record<string, unknown>) {
  const method = String(input.method) as Method;
  if (!methodsOffered().includes(method)) throw new Error(method === "sms" ? "Text messages are not set up on this hub. Ask your admin, or use an authenticator app." : method === "email" ? "This hub can't send email yet. Use an authenticator app." : "Pick an authenticator app, text message or email.");
  const pending: Pending = { ticket: crypto.randomBytes(12).toString("base64url"), userId: user.id, purpose: "setup", method, tries: 0, sends: 1, expiresAt: Date.now() + TEN_MIN };
  let out: Record<string, string> = { method };
  if (method === "totp") {
    const secret = newSecret();
    pending.secret = sealSecret(secret);
    const uri = `otpauth://totp/${encodeURIComponent(`Ripple:${user.email}`)}?secret=${secret}&issuer=Ripple`;
    out = { method, secret: secret.match(/.{4}/g)!.join(" "), qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
  } else {
    if (method === "sms") pending.phone = cleanPhone(input.phone);
    const code = sixDigits();
    pending.code = digest(code);
    await deliver(method, { email: user.email, phone: pending.phone }, code);
    out = { method, sentTo: method === "sms" ? maskPhone(pending.phone!) : maskEmail(user.email) };
  }
  savePendings([...withoutUser(user.id, "setup"), pending]);
  return out;
}

/** Second step: the first code proves it works. Returns what to save on the account, and the backup codes to show once. */
export function finishSetup(user: Person, codeInput: unknown): { twoFactor: TwoFactor; backupCodes: string[] } {
  const list = pendings();
  const p = list.find((x) => x.userId === user.id && x.purpose === "setup");
  if (!p) throw new Error("That set-up has expired. Start it again.");
  const code = String(codeInput ?? "").replace(/\s/g, "");
  p.tries++;
  const ok = /^\d{6}$/.test(code) && (p.method === "totp" ? totpOk(openSecret(p.secret ?? "") ?? "", code) : same(p.code!, digest(code)));
  if (!ok) {
    savePendings(p.tries >= 5 ? list.filter((x) => x !== p) : list);
    throw new Error(p.tries >= 5 ? "Too many wrong codes. Start the set-up again." : "That code is not right. Check it and try again.");
  }
  savePendings(list.filter((x) => x !== p));
  const backupCodes = Array.from({ length: 8 }, () => crypto.randomBytes(5).toString("hex"));
  return { twoFactor: { method: p.method, secret: p.secret, phone: p.phone, enabledAt: new Date().toISOString(), backup: backupCodes.map(digest) }, backupCodes: backupCodes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`) };
}

export const describe = (tf?: TwoFactor) => (tf ? { on: true, method: tf.method, phone: tf.phone ? maskPhone(tf.phone) : "", enabledAt: tf.enabledAt, backupLeft: tf.backup.length } : { on: false });
