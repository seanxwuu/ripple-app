import * as store from "./store";
import { slackNotify, slackReady } from "./slack";
import { siteUrl } from "./mailer";

// Notifications: what is worth interrupting someone for, and where it goes.
// Each kind can be switched on or off, and so can each place: the bell inside
// Ripple, and Slack. A team that lives in Slack can switch the bell off.

export const REPLY_KINDS = ["question", "praise", "lead", "complaint", "spam", "other"] as const;
export type ReplyKind = (typeof REPLY_KINDS)[number];
export type NotifySettings = { inApp: boolean; slack: boolean; replies: Record<ReplyKind, boolean>; autoSent: boolean; needsReview: boolean; failures: boolean };
const DEFAULT: NotifySettings = {
  inApp: true, slack: true,
  replies: { question: true, praise: false, lead: true, complaint: true, spam: false, other: false },
  autoSent: true, needsReview: true, failures: true,
};
export type Notification = { id: string; at: string; kind: string; title: string; body: string; href: string; read?: boolean };

export function getNotifySettings(): NotifySettings & { slackConnected: boolean } {
  const saved = store.read<Partial<NotifySettings>>("notify-settings", {});
  return { ...DEFAULT, ...saved, replies: { ...DEFAULT.replies, ...(saved.replies ?? {}) }, slackConnected: slackReady() };
}

export function saveNotifySettings(input: Record<string, any>) {
  const before = getNotifySettings();
  const flag = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
  const next: NotifySettings = {
    inApp: flag(input.inApp, before.inApp), slack: flag(input.slack, before.slack),
    replies: Object.fromEntries(REPLY_KINDS.map((k) => [k, flag(input.replies?.[k], before.replies[k])])) as Record<ReplyKind, boolean>,
    autoSent: flag(input.autoSent, before.autoSent), needsReview: flag(input.needsReview, before.needsReview), failures: flag(input.failures, before.failures),
  };
  store.write("notify-settings", next);
  return getNotifySettings();
}

export const listNotifications = () => store.read<Notification[]>("notifications", []);
export function markNotificationsRead() {
  store.write("notifications", listNotifications().map((n) => ({ ...n, read: true })));
}
export const clearNotifications = () => store.write("notifications", []);

/** Tells people about something. `always` reaches Slack and the bell whatever the switches say. */
export async function notify(event: { kind: "reply" | "autoSent" | "needsReview" | "failure" | "posted"; reply?: ReplyKind; title: string; body: string; href: string; mentionEmail?: string; always?: boolean }) {
  const s = getNotifySettings();
  const wanted = event.always || (event.kind === "reply" ? Boolean(event.reply && s.replies[event.reply]) : event.kind === "autoSent" ? s.autoSent : event.kind === "needsReview" ? s.needsReview : event.kind === "failure" ? s.failures : true);
  if (!wanted) return;
  if (s.inApp || (event.always && !s.slackConnected)) {
    store.write("notifications", [{ id: store.id("ntf"), at: new Date().toISOString(), kind: event.kind, title: event.title.slice(0, 140), body: event.body.slice(0, 400), href: event.href }, ...listNotifications()].slice(0, 200));
  }
  if ((s.slack || event.always) && s.slackConnected) {
    const link = siteUrl() ? ` <${siteUrl()}${event.href}|Open in Ripple>` : "";
    await slackNotify(`*${event.title}*\n${event.body.slice(0, 600)}${link}`, event.mentionEmail).catch((error) => console.error("slack notify:", error));
  }
}
