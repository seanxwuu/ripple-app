import dns from "node:dns/promises";
import net from "node:net";
import nodemailer from "nodemailer";
import * as store from "./store";
import { openSecret, sealSecret } from "./connections";
import { isPrivateAddress, STRICT_URLS } from "./safe-fetch";

// Email the hub itself sends: invites and password reset links. Set up once
// by the admin on the Team page, for the whole hub. Two ways to send:
// a mailbox over SMTP (Gmail, Outlook or any provider; needs no domain of
// your own) or Resend's API (needs a verified domain). Passwords and keys are
// encrypted at rest like every other saved secret.

const SYSTEM = "_system";
type Stored = { provider: "smtp" | "resend"; from: string; fromName: string; host: string; port: number; user: string; pass: string; resendKey: string; siteUrl: string; updatedAt: string };

const stored = () => store.read<Stored | null>("mail", null, SYSTEM);
const clean = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/** Where links in emails point. Never taken from the request, which a sender can forge. */
export function siteUrl() {
  const env = process.env.HUB_PUBLIC_URL || (process.env.SITE_ADDRESS ? `https://${process.env.SITE_ADDRESS}` : "");
  return (env || stored()?.siteUrl || "").replace(/\/+$/, "");
}

export const mailReady = () => {
  const m = stored();
  return Boolean(m && m.from && siteUrl() && (m.provider === "resend" ? m.resendKey : m.host && m.user && m.pass));
};

/** Settings for the admin screen. Secrets are reported as set or not, never returned. */
export function mailSettings() {
  const m = stored();
  return { provider: m?.provider ?? "smtp", from: m?.from ?? "", fromName: m?.fromName ?? "Ripple", host: m?.host ?? "", port: m?.port ?? 465, user: m?.user ?? "", hasPass: Boolean(m?.pass), hasResendKey: Boolean(m?.resendKey), siteUrl: siteUrl(), siteUrlFixed: Boolean(process.env.HUB_PUBLIC_URL || process.env.SITE_ADDRESS), ready: mailReady() };
}

export function saveMail(input: Record<string, unknown>) {
  const before = stored();
  const provider = input.provider === "resend" ? "resend" : "smtp";
  const from = clean(input.from).toLowerCase();
  if (!isEmail(from)) throw new Error("Enter the address emails should come from.");
  const port = Math.round(Number(input.port)) || 465;
  if (![25, 465, 587, 2525].includes(port)) throw new Error("Use port 465 or 587 (or 25 or 2525 if your provider says so).");
  let site = clean(input.siteUrl).replace(/\/+$/, "");
  if (site) {
    try {
      const url = new URL(site);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
      site = url.origin;
    } catch {
      throw new Error("The hub address must be a web address, like https://hub.yourcompany.com");
    }
  }
  // A blank password or key keeps the one already saved.
  const pass = clean(input.pass, 400);
  const resendKey = clean(input.resendKey, 400);
  const next: Stored = {
    provider, from, fromName: clean(input.fromName, 60) || "Ripple",
    host: clean(input.host, 200).toLowerCase(), port, user: clean(input.user, 200),
    pass: pass ? sealSecret(pass) : before?.pass ?? "",
    resendKey: resendKey ? sealSecret(resendKey) : before?.resendKey ?? "",
    siteUrl: site || before?.siteUrl || "", updatedAt: new Date().toISOString(),
  };
  if (provider === "smtp" && (!next.host || !next.user || !next.pass)) throw new Error("SMTP needs a server, a username and a password.");
  if (provider === "resend" && !next.resendKey) throw new Error("Enter the Resend API key.");
  store.write("mail", next, SYSTEM);
  return mailSettings();
}

export function clearMail() {
  store.remove("mail", SYSTEM);
}

async function assertPublicHost(host: string) {
  if (!STRICT_URLS) return;
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addresses.length) throw new Error(`Could not find the mail server ${host}.`);
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new Error("The mail server points to a private or internal address, which is not allowed on this server.");
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function sendMail(message: { to: string; subject: string; text: string; link?: { label: string; url: string } }) {
  const m = stored();
  if (!m || !mailReady()) throw new Error("Email sending is not set up on this hub.");
  const text = message.link ? `${message.text}\n\n${message.link.label}: ${message.link.url}` : message.text;
  const html =
    `<div style="font:15px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#17191c;max-width:520px">` +
    message.text.split("\n\n").map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("") +
    (message.link ? `<p><a href="${escapeHtml(message.link.url)}" style="display:inline-block;background:#156f5f;color:#fff;text-decoration:none;font-weight:600;border-radius:8px;padding:10px 16px">${escapeHtml(message.link.label)}</a></p><p style="font-size:13px;color:#6a6f76">Or paste this into your browser:<br>${escapeHtml(message.link.url)}</p>` : "") +
    `</div>`;
  const from = `${m.fromName.replace(/["<>\r\n]/g, "")} <${m.from}>`;

  if (m.provider === "resend") {
    const base = (process.env.RESEND_API_BASE || "https://api.resend.com").replace(/\/+$/, "");
    const res = await fetch(`${base}/emails`, {
      method: "POST",
      headers: { Authorization: `Bearer ${openSecret(m.resendKey) ?? ""}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [message.to], subject: message.subject, text, html }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const detail = await res.json().then((d) => d?.message || d?.error?.message).catch(() => "");
      throw new Error(`Resend refused the email (${res.status})${detail ? `: ${detail}` : ""}.`);
    }
    return;
  }
  await assertPublicHost(m.host);
  const transport = nodemailer.createTransport({ host: m.host, port: m.port, secure: m.port === 465, auth: { user: m.user, pass: openSecret(m.pass) ?? "" }, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 20_000 });
  try {
    await transport.sendMail({ from, to: message.to, subject: message.subject, text, html });
  } catch (error) {
    const code = (error as { code?: string; responseCode?: number }).responseCode ?? (error as { code?: string }).code;
    throw new Error(code === "EAUTH" || code === 535 ? "The mail server rejected the username or password. For Gmail, use an app password, not your normal one." : `The mail server refused the email${code ? ` (${code})` : ""}. Check the server, port and login.`);
  }
}

// ---------- The emails ----------

export const inviteEmail = (to: string, token: string, workspace: string, invitedBy: string) =>
  sendMail({ to, subject: /ripple/i.test(workspace) ? `You're invited to ${workspace}` : `You're invited to ${workspace} on Ripple`, text: `${invitedBy} invited you to join ${workspace} on Ripple.\n\nThe link works once and expires in 7 days.`, link: { label: "Accept the invite", url: `${siteUrl()}/login?invite=${token}` } });

export const resetEmail = (to: string, token: string, hours: number) =>
  sendMail({ to, subject: "Reset your Ripple password", text: `Someone asked to reset the password for this account. If that was you, choose a new one with the link below. It works once and expires in ${hours === 1 ? "an hour" : `${hours} hours`}.\n\nIf you didn't ask, ignore this email and your password stays as it is.`, link: { label: "Choose a new password", url: `${siteUrl()}/login?reset=${token}` } });

export const testEmail = (to: string) => sendMail({ to, subject: "Ripple email test", text: "If you are reading this, Ripple can send email from this address.\n\nInvites and password reset links will now be emailed." });
