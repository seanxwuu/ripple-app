import crypto from "node:crypto";
import * as store from "./store";
import { connected, setting } from "./connections";
import { currentWorkspace, withWorkspace } from "./session";

// Slack: notifications to a channel, a ping for the person who needs to act,
// and (with the Events API pointed at /api/slack/events) Crest answering
// when it is mentioned or sent a direct message.

const API = () => (process.env.SLACK_API_BASE || "https://slack.com/api").replace(/\/+$/, "");
const SYSTEM = "_system";

async function slack(method: string, body: Record<string, unknown>, get = false) {
  const res = await fetch(`${API()}/${method}${get ? `?${new URLSearchParams(body as Record<string, string>)}` : ""}`, {
    method: get ? "GET" : "POST",
    headers: { Authorization: `Bearer ${setting("slack")}`, ...(get ? {} : { "Content-Type": "application/json; charset=utf-8" }) },
    body: get ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(`Slack answered: ${data.error || res.status}${data.error === "not_in_channel" ? ". Invite the app to the channel with /invite." : data.error === "missing_scope" ? `. The app needs the ${data.needed || "right"} scope.` : ""}`);
  return data;
}

export const slackReady = () => connected("slack");

/** Posts to the notifications channel. With an email, the matching Slack member is mentioned. */
export async function slackNotify(text: string, mentionEmail?: string) {
  if (!slackReady()) return false;
  let mention = "";
  if (mentionEmail) {
    try {
      mention = `<@${(await slack("users.lookupByEmail", { email: mentionEmail }, true)).user.id}> `;
    } catch {
      // No member with that address, or no permission to look people up: post without the ping.
    }
  }
  await slack("chat.postMessage", { channel: setting("slack", "channel")!.replace(/^#/, ""), text: `${mention}${text}`, unfurl_links: false });
  return true;
}

export async function testSlack() {
  const who = await slack("auth.test", {});
  // Remember which Ripple workspace this Slack workspace belongs to, for incoming questions.
  store.write("slack-teams", { ...store.read<Record<string, string>>("slack-teams", {}, SYSTEM), [who.team_id]: currentWorkspace() }, SYSTEM);
  await slack("chat.postMessage", { channel: setting("slack", "channel")!.replace(/^#/, ""), text: "Ripple is connected. Notifications will arrive here." });
  return `Connected to ${who.team} as ${who.user}. A test message was posted to ${setting("slack", "channel")}.`;
}

/**
 * One request from Slack's Events API. Answers the address check, and passes
 * mentions and direct messages to Crest. Slack wants an answer within
 * three seconds, so the reply is written after this returns.
 */
export async function slackEvent(rawBody: string, headers: Headers, answer: (question: string) => Promise<string>): Promise<{ status: number; body: unknown }> {
  let payload: any;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { error: "Not JSON" } };
  }
  const workspace = store.read<Record<string, string>>("slack-teams", {}, SYSTEM)[payload.team_id];
  if (!workspace) return { status: 404, body: { error: "This Slack workspace is not connected. Press Test on the Slack connection in Ripple first." } };
  return withWorkspace(workspace, async () => {
    const secret = setting("slack", "signingSecret");
    const stamp = headers.get("x-slack-request-timestamp") ?? "";
    const given = headers.get("x-slack-signature") ?? "";
    const expected = secret ? `v0=${crypto.createHmac("sha256", secret).update(`v0:${stamp}:${rawBody}`).digest("hex")}` : "";
    if (!secret || Math.abs(Date.now() / 1000 - Number(stamp)) > 300 || given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) return { status: 401, body: { error: "Signature check failed." } };
    if (payload.type === "url_verification") return { status: 200, body: { challenge: payload.challenge } };
    const event = payload.event ?? {};
    // Retries of something already being answered, and the app's own messages, are ignored.
    if (headers.get("x-slack-retry-num") || event.bot_id || event.subtype) return { status: 200, body: { ok: true } };
    if (event.type === "app_mention" || (event.type === "message" && event.channel_type === "im")) {
      const question = String(event.text ?? "").replace(/<@[A-Z0-9]+>/g, "").trim();
      if (question) {
        void withWorkspace(workspace, async () => {
          let reply: string;
          try {
            reply = await answer(question);
          } catch (error) {
            reply = `I couldn't answer that: ${error instanceof Error ? error.message : error}`;
          }
          await slack("chat.postMessage", { channel: event.channel, thread_ts: event.thread_ts ?? (event.type === "app_mention" ? event.ts : undefined), text: reply.slice(0, 3500) }).catch((error) => console.error("slack reply:", error));
        });
      }
    }
    return { status: 200, body: { ok: true } };
  });
}
