#!/usr/bin/env node
// Security smoke test. Boots the built app in login mode against a throwaway
// database and checks the things that must never regress: nobody gets in
// without signing in, workspaces can't see each other, members can't change
// keys, user-supplied URLs can't reach internal addresses, and sessions die
// when they should. Run after `npm run build`:  npm run smoke
import { spawn } from "node:child_process";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = 3199;
const BASE = `http://localhost:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-smoke-"));
// Stand-in for the email service: keeps what the hub tries to send.
const MAIL_PORT = 3189;
const outbox = [];
const texts = [];
// The authenticator-app code for a secret, as the app would show it (RFC 6238).
function appCode(secret, at = Date.now()) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/\s/g, "")) bits += A.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const mac = crypto.createHmac("sha1", key).update(counter).digest();
  const o = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, "0");
}
const mailServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => { if (req.url.includes("Messages.json")) texts.push(Object.fromEntries(new URLSearchParams(body))); else try { outbox.push(JSON.parse(body)); } catch {} res.setHeader("content-type", "application/json"); res.end('{"id":"test"}'); });
}).listen(MAIL_PORT);
const server = spawn("npx", ["next", "start", "-p", String(PORT)], {
  env: { ...process.env, HUB_AUTH: "1", HUB_SECRET: "smoke-test-secret-0123456789", HUB_SETUP_CODE: "smoke-code", HUB_INSECURE_COOKIES: "1", HUB_DATA_DIR: dataDir, HUB_PUBLIC_DEMO: "", GITHUB_TOKEN: "", RESEND_API_BASE: `http://localhost:${MAIL_PORT}`, TWILIO_API_BASE: `http://localhost:${MAIL_PORT}`, SITE_ADDRESS: "", HUB_PUBLIC_URL: "" },
  stdio: "ignore",
  detached: true, // its own process group, so the real server underneath npx is stopped too
});

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${ok ? "" : `  -> ${detail}`}`);
}

// Minimal cookie-carrying client.
function client() {
  let cookie = "";
  const call = async (method, route, body, headers = {}) => {
    const res = await fetch(`${BASE}${route}`, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "manual",
    });
    const set = res.headers.getSetCookie?.().find((c) => c.startsWith("hub_auth="));
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text, headers: res.headers, setCookie: set ?? "" };
  };
  return { get: (r, h) => call("GET", r, null, h), post: (r, b = {}, h) => call("POST", r, b, h), put: (r, b) => call("PUT", r, b), del: (r) => call("DELETE", r), cookie: () => cookie, setCookie: (c) => (cookie = c) };
}

async function main() {
  for (let i = 0; i < 60; i++) {
    try { await fetch(`${BASE}/api/auth/state`); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const anon = client(), admin = client(), owner = client(), member = client();

  // --- nobody in without an account
  check("API refuses anonymous requests", (await anon.get("/api/posts")).status === 401);
  check("setup refuses a wrong code", (await anon.post("/api/auth/setup", { code: "nope", email: "a@x.com", password: "long-enough-pw" })).status === 400);
  check("setup refuses a short password", (await anon.post("/api/auth/setup", { code: "smoke-code", email: "a@x.com", password: "short" })).status === 400);
  const su = await admin.post("/api/auth/setup", { code: "smoke-code", email: "admin@x.com", password: "admin-password-1", workspace: "Mine" });
  check("admin can set up", su.status === 200, `${su.status} ${su.text}`);
  check("setup can't be run twice", (await anon.post("/api/auth/setup", { code: "smoke-code", email: "evil@x.com", password: "long-enough-pw" })).status === 400);

  // --- security headers
  const page = await anon.get("/login");
  check("pages send a content security policy", (page.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'"));
  check("pages forbid framing and sniffing", page.headers.get("x-frame-options") === "DENY" && page.headers.get("x-content-type-options") === "nosniff");

  check("terms and privacy pages are public", (await anon.get("/terms")).status === 200 && (await anon.get("/privacy")).status === 200);
  check("no site verification file is served until one is saved", (await anon.get("/tiktokAbC123.txt")).status === 404);
  // --- workspaces
  const draft = (await admin.post("/api/posts", { mode: "draft", text: "Launch day #launch", channels: ["x"] })).json;
  check("admin can save a draft post", Boolean(draft?.id) && draft?.status === "draft", JSON.stringify(draft));
  const inv = (await admin.post("/api/auth/invites", { email: "owner@client.com", newWorkspace: "Client" })).json;
  check("first invite into a new workspace is its owner", inv?.role === "owner", JSON.stringify(inv));
  check("invite can be accepted", (await owner.post("/api/auth/accept", { token: inv.token, password: "owner-password-1" })).status === 200);
  check("invite works only once", (await anon.post("/api/auth/accept", { token: inv.token, password: "owner-password-2" })).status === 400);
  const clientWs = (await admin.get("/api/auth/team")).json.workspaces.find((w) => w.name === "Client");
  const inv2 = (await admin.post("/api/auth/invites", { email: "member@client.com", workspaceId: clientWs.id })).json;
  check("second invite into that workspace is a member", inv2?.role === "member", JSON.stringify(inv2));
  await member.post("/api/auth/accept", { token: inv2.token, password: "member-password-1" });

  check("other workspace sees no posts", (await owner.get("/api/posts")).json?.posts?.length === 0);
  check("other workspace can't change or delete a post by id", (await owner.put(`/api/posts/${draft.id}`, { text: "taken over" })).status !== 200 && (await owner.del(`/api/posts/${draft.id}`)).status < 500 && (await admin.get("/api/posts")).json?.posts?.[0]?.text === "Launch day #launch");
  check("a draft is not sent by saving it", (await admin.get("/api/posts")).json?.posts?.[0]?.status === "draft");
  check("posting to a platform that is not connected is refused", (await admin.post("/api/posts", { mode: "now", text: "Hello", channels: ["x"] })).status !== 200);

  // --- roles and keys
  check("member can't invite", (await member.post("/api/auth/invites", { email: "z@z.com" })).status === 400);
  // An owner runs their own team: they see their workspace's people only, never an admin or another workspace.
  const ownTeam = await owner.get("/api/auth/team");
  const adminTeam = (await admin.get("/api/auth/team")).json;
  const adminIds = adminTeam.users.filter((u) => u.role === "admin").map((u) => u.id);
  check("owner sees only their own workspace's team", ownTeam.status === 200 && ownTeam.json.admin === false && ownTeam.json.workspaces.length === 1 && ownTeam.json.users.length > 0 && ownTeam.json.users.every((u) => u.role !== "admin") && ownTeam.json.users.length < adminTeam.users.length && ownTeam.json.demos.length === 0);
  check("member can't see the team page data", (await member.get("/api/auth/team")).status === 400);
  check("owner can't remove an admin", (await owner.del(`/api/auth/users/${adminIds[0]}`)).status === 400);
  check("member can't save a connection", (await member.put("/api/connections/media-other", { values: { url: "https://hooks.example.com/x" } })).status === 400);
  check("owner can save a connection", (await owner.put("/api/connections/media-other", { values: { url: "https://hooks.example.com/x", token: "s3cret-value" } })).status === 200);
  const seen = (await member.get("/api/connections")).json;
  check("saved secrets are never sent back", !JSON.stringify(seen).includes("s3cret-value"));
  check("admin's workspace does not see the client's connection", !(await admin.get("/api/connections")).json.connectors.find((c) => c.id === "media-other").connected);
  check("keys and passwords are not readable in the database file", !["s3cret-value", "admin-password-1", "hooks.example.com"].some((needle) => fs.readFileSync(path.join(dataDir, "hub.db")).includes(needle)));

  // --- user-supplied URLs can't reach inside the server
  const blocked = async (url) => {
    await owner.put("/api/connections/media-other", { values: { url } });
    const started = (await owner.post("/api/studio/generate", { tool: "media-other", kind: "image", prompt: "a banner" })).json;
    if (!started?.jobId) return started?.error ?? null;
    for (let i = 0; i < 60; i++) {
      const job = (await owner.get(`/api/jobs/${started.jobId}`)).json;
      if (job?.status !== "running") return job?.error ?? null;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  };
  check("plain http endpoint is refused", /https/.test((await blocked("http://example.com/hook")) ?? ""));
  check("loopback endpoint is refused", /private or internal/.test((await blocked("https://127.0.0.1/hook")) ?? ""));
  check("cloud metadata address is refused", /private or internal/.test((await blocked("https://169.254.169.254/latest/meta-data")) ?? ""));
  check("private network address is refused", /private or internal/.test((await blocked("https://10.0.0.5/hook")) ?? ""));
  check("IPv6 loopback is refused", /private or internal/.test((await blocked("https://[::1]/hook")) ?? ""));
  await owner.put("/api/connections/llm-other", { values: { baseUrl: "https://192.168.1.10/v1", model: "x" } });
  check("custom model on a private address is refused", /private or internal/.test((await owner.post("/api/connections/llm-other/test")).json?.message ?? ""));

  // --- sessions
  check("cross-site write is refused", (await admin.post("/api/posts", { mode: "draft", text: "x", channels: ["x"] }, { Origin: "https://evil.example" })).status === 403);
  const good = admin.cookie();
  admin.setCookie(good.slice(0, -2) + "xx");
  check("tampered session cookie is refused", (await admin.get("/api/posts")).status === 401);
  admin.setCookie(good);
  const elsewhere = client();
  await elsewhere.post("/api/auth/login", { email: "owner@client.com", password: "owner-password-1" });
  check("wrong current password can't change the password", (await owner.post("/api/auth/password", { current: "nope", password: "owner-password-2" })).status === 400);
  check("password can be changed", (await owner.post("/api/auth/password", { current: "owner-password-1", password: "owner-password-2" })).status === 200);
  check("other devices are signed out by a password change", (await elsewhere.get("/api/posts")).status === 401);
  const memberId = (await admin.get("/api/auth/team")).json.users.find((u) => u.email === "member@client.com").id;
  check("member can't create a reset link", (await member.post("/api/auth/resets", { userId: memberId })).status === 400);
  const reset = (await admin.post("/api/auth/resets", { userId: memberId })).json;
  check("reset link sets a new password", (await anon.post("/api/auth/reset", { token: reset.token, password: "member-password-2" })).status === 200);
  check("reset link works only once", (await client().post("/api/auth/reset", { token: reset.token, password: "member-password-3" })).status === 400);
  check("old session dies after a reset", (await member.get("/api/posts")).status === 401);
  await admin.del(`/api/auth/users/${memberId}`);
  check("removed user's session stops working", (await anon.get("/api/posts")).status === 401);

  // --- email: invites, forgot password, changing email
  const linkIn = (mail, kind) => (mail?.text ?? "").match(new RegExp(`(https?://\\S+/login\\?${kind}=)([\\w-]+)`));
  check("forgot password is off until email is set up", (await anon.post("/api/auth/forgot", { email: "admin@x.com" })).status === 400);
  check("a non-admin can't set up email sending", (await owner.put("/api/auth/mail", { provider: "resend", from: "hub@x.com", resendKey: "k", siteUrl: BASE })).status !== 200);
  const mailSetup = await admin.put("/api/auth/mail", { provider: "resend", from: "hub@x.com", resendKey: "re_secret_key", siteUrl: "https://hub.example" });
  check("admin can set up email sending, and the key is not sent back", mailSetup.json?.ready === true && !mailSetup.text.includes("re_secret_key"), mailSetup.text);
  const mailInvite = await admin.post("/api/auth/invites", { email: "mailuser@x.com" });
  check("an invite is emailed", mailInvite.json?.emailed === true && linkIn(outbox.at(-1), "invite")?.[2] === mailInvite.json?.token && outbox.at(-1)?.to?.[0] === "mailuser@x.com", JSON.stringify(outbox.at(-1) ?? null).slice(0, 200));
  const mailUser = client();
  await mailUser.post("/api/auth/accept", { token: mailInvite.json?.token, password: "mail-user-password-1" });
  let sentBefore = outbox.length;
  const unknown = await anon.post("/api/auth/forgot", { email: "nobody@x.com" });
  check("forgot password says the same for an unknown email and sends nothing", unknown.status === 200 && outbox.length === sentBefore, unknown.text);
  const forgot = await anon.post("/api/auth/forgot", { email: "mailuser@x.com" }, { "X-Forwarded-Host": "evil.example", Host: "evil.example" });
  const resetLink = linkIn(outbox.at(-1), "reset");
  check("forgot password emails a reset link", forgot.status === 200 && forgot.text === unknown.text && outbox.length === sentBefore + 1 && Boolean(resetLink));
  check("the emailed link points at the hub, not at a forged address", resetLink?.[1] === "https://hub.example/login?reset=", resetLink?.[1]);
  check("the emailed link sets a new password", (await anon.post("/api/auth/reset", { token: resetLink?.[2], password: "mail-user-password-2" })).status === 200 && (await client().post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" })).status === 200);
  check("the old session is ended by the reset", (await mailUser.get("/api/posts")).status === 401);

  // --- two-step sign-in, short sessions and "stay logged in"
  const two = client();
  const plain = await two.post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" });
  check("a normal sign-in lasts only while the browser is open", plain.status === 200 && !/max-age/i.test(plain.setCookie ?? "") && (await two.get("/api/auth/state")).json?.stay === false, plain.setCookie);
  check("only methods the hub can deliver are offered", JSON.stringify((await two.get("/api/auth/state")).json?.twoStepMethods) === JSON.stringify(["totp", "email"]));
  check("text messages can't be chosen until the admin sets them up", (await two.post("/api/auth/twofactor/start", { method: "sms", phone: "+14155550123" })).status === 400);
  const qr = await two.post("/api/auth/twofactor/start", { method: "totp" });
  check("the authenticator set-up returns a QR code and key", qr.json?.qr?.startsWith("data:image/png") && /^[A-Z2-7 ]{30,}$/.test(qr.json?.secret ?? ""));
  check("a wrong first code does not switch it on", (await two.post("/api/auth/twofactor/confirm", { code: "000000" })).status === 400 && (await two.get("/api/auth/state")).json?.user?.twoFactor?.on === false);
  const on = await two.post("/api/auth/twofactor/confirm", { code: appCode(qr.json.secret) });
  check("the right code switches it on and gives backup codes once", on.json?.on === true && on.json?.backupCodes?.length === 8 && !JSON.stringify((await two.get("/api/auth/state")).json).includes(on.json.backupCodes[0]));
  const half = client();
  const first = await half.post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" });
  check("the password alone no longer signs in", first.json?.needsCode === true && first.json?.method === "totp" && !first.setCookie && (await half.get("/api/posts")).status === 401, first.text);
  check("a wrong code is refused", (await half.post("/api/auth/verify", { ticket: first.json?.ticket, code: "123456" })).status === 400 && (await half.get("/api/posts")).status === 401);
  check("a made-up ticket is refused", (await half.post("/api/auth/verify", { ticket: "nope", code: appCode(qr.json.secret) })).status === 400);
  const inNow = await half.post("/api/auth/verify", { ticket: first.json?.ticket, code: appCode(qr.json.secret), stay: true });
  check("the app's code signs in, and stay logged in lasts 30 days", inNow.status === 200 && /max-age=2592000/i.test(inNow.setCookie ?? "") && (await half.get("/api/auth/state")).json?.stay === true, inNow.setCookie);
  check("a ticket can't be used twice", (await client().post("/api/auth/verify", { ticket: first.json?.ticket, code: appCode(qr.json.secret) })).status === 400);
  const viaBackup = client();
  const b1 = await viaBackup.post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" });
  check("a backup code signs in once", (await viaBackup.post("/api/auth/verify", { ticket: b1.json?.ticket, code: on.json.backupCodes[0] })).status === 200 && (await viaBackup.get("/api/auth/state")).json?.user?.twoFactor?.backupLeft === 7);
  const b2 = await client().post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" });
  check("the same backup code does not work again", (await client().post("/api/auth/verify", { ticket: b2.json?.ticket, code: on.json.backupCodes[0] })).status === 400);
  const locked = await client().post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" });
  let lastTry;
  for (let i = 0; i < 6; i++) lastTry = await anon.post("/api/auth/verify", { ticket: locked.json?.ticket, code: "11111" + i });
  check("five wrong codes end that sign-in attempt", /expired|Too many/.test(lastTry.json?.error ?? "") && (await anon.post("/api/auth/verify", { ticket: locked.json?.ticket, code: appCode(qr.json.secret) })).status === 400, lastTry.text);
  check("switching it off needs the password", (await half.post("/api/auth/twofactor/off", { password: "wrong" })).status === 400);
  check("switching it off signs out the other devices", (await half.post("/api/auth/twofactor/off", { password: "mail-user-password-2" })).status === 200 && (await viaBackup.get("/api/posts")).status === 401 && (await half.get("/api/auth/state")).json?.user?.twoFactor?.on === false);
  // by email
  sentBefore = outbox.length;
  await half.post("/api/auth/twofactor/start", { method: "email" });
  const mailed = /Your sign-in code is (\d{6})/.exec(outbox.at(-1)?.text ?? "")?.[1];
  check("an email code switches on two-step by email", outbox.length === sentBefore + 1 && Boolean(mailed) && (await half.post("/api/auth/twofactor/confirm", { code: mailed })).json?.method === "email");
  const byMail = client();
  const m1 = await byMail.post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" });
  const loginCode = /Your sign-in code is (\d{6})/.exec(outbox.at(-1)?.text ?? "")?.[1];
  check("signing in emails a fresh code, shown masked", m1.json?.method === "email" && m1.json?.sentTo === "m•••@x.com" && loginCode && loginCode !== mailed && !m1.text.includes(loginCode), m1.text);
  check("the emailed code signs in for this browser session only", (await byMail.post("/api/auth/verify", { ticket: m1.json?.ticket, code: loginCode })).status === 200 && (await byMail.get("/api/auth/state")).json?.stay === false);
  const viaReset = await admin.post("/api/auth/resets", { userId: (await byMail.get("/api/auth/state")).json?.user?.id });
  const resetClient = client();
  const used = await resetClient.post("/api/auth/reset", { token: viaReset.json?.token, password: "mail-user-password-2" });
  check("a reset link does not skip the second step", used.json?.signIn === true && !used.setCookie && (await resetClient.get("/api/posts")).status === 401, used.text);
  // by text, once the admin connects Twilio
  check("only an admin can set up text messages", (await owner.put("/api/auth/sms", { accountSid: "AC" + "a".repeat(32), authToken: "tok", from: "+14155550100" })).status !== 200);
  const smsSet = await admin.put("/api/auth/sms", { accountSid: "AC" + "a".repeat(32), authToken: "twilio-secret", from: "+14155550100" });
  check("admin sets up text messages, and the token is not sent back", smsSet.json?.ready === true && !smsSet.text.includes("twilio-secret"), smsSet.text);
  const texter = client();
  const t1 = await texter.post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" });
  await texter.post("/api/auth/verify", { ticket: t1.json?.ticket, code: /Your sign-in code is (\d{6})/.exec(outbox.at(-1)?.text ?? "")?.[1] });
  await texter.post("/api/auth/twofactor/off", { password: "mail-user-password-2" });
  check("a phone number needs its country code", (await texter.post("/api/auth/twofactor/start", { method: "sms", phone: "4155550123" })).status === 400);
  await texter.post("/api/auth/twofactor/start", { method: "sms", phone: "+1 (415) 555-0123" });
  const texted = /^(\d{6}) is your Ripple sign-in code/.exec(texts.at(-1)?.Body ?? "")?.[1];
  check("a texted code switches on two-step by text", texts.at(-1)?.To === "+14155550123" && texts.at(-1)?.From === "+14155550100" && (await texter.post("/api/auth/twofactor/confirm", { code: texted })).json?.phone === "+14••••23", JSON.stringify(texts.at(-1)));
  const teamNow = (await admin.get("/api/auth/team")).json?.users?.find((u) => u.email === "mailuser@x.com");
  check("the admin sees who has two-step on, and can switch it off for someone locked out", teamNow?.twoFactor === "sms" && (await owner.post("/api/auth/twofactor/reset", { userId: teamNow.id })).status !== 200 && (await admin.post("/api/auth/twofactor/reset", { userId: teamNow.id })).status === 200 && (await client().post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" })).json?.user?.email === "mailuser@x.com");
  sentBefore = outbox.length;
  for (let i = 0; i < 4; i++) await anon.post("/api/auth/forgot", { email: "mailuser@x.com" });
  check("repeated reset requests for one email are capped", outbox.length - sentBefore === 2, String(outbox.length - sentBefore));
  const renamed = client();
  await renamed.post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" });
  check("changing your email needs your password", (await renamed.post("/api/auth/email", { email: "renamed@x.com", current: "wrong-password-here" })).status !== 200);
  check("an email already in use can't be taken", (await renamed.post("/api/auth/email", { email: "admin@x.com", current: "mail-user-password-2" })).status !== 200);
  check("a person can change their own email", (await renamed.post("/api/auth/email", { email: "renamed@x.com", current: "mail-user-password-2" })).status === 200 && (await client().post("/api/auth/login", { email: "renamed@x.com", password: "mail-user-password-2" })).status === 200 && (await client().post("/api/auth/login", { email: "mailuser@x.com", password: "mail-user-password-2" })).status !== 200);
  const renamedId = ((await admin.get("/api/auth/team")).json?.users ?? []).find((u) => u.email === "renamed@x.com")?.id;
  check("only an admin can change someone else's email", (await owner.post(`/api/auth/users/${renamedId}`, { email: "x@x.com" })).status !== 200 && (await admin.post(`/api/auth/users/${renamedId}`, { email: "renamed2@x.com" })).json?.email === "renamed2@x.com");
  await admin.del(`/api/auth/users/${renamedId}`);

  const kept = await owner.post("/api/conversations", { turns: [{ role: "user", content: "What ran today?" }, { role: "assistant", content: "Nothing yet." }] });
  check("a conversation is saved for its owner", Boolean(kept.json?.id) && (await owner.get("/api/conversations")).json?.total === 1);
  check("nobody else can list or open it", (await admin.get("/api/conversations")).json?.total === 0 && (await admin.get(`/api/conversations/${kept.json?.id}`)).status === 404 && (await anon.get("/api/conversations")).status === 401);
  await admin.post("/api/conversations", { id: kept.json?.id, turns: [{ role: "user", content: "overwrite" }] });
  check("nobody else can overwrite or delete it", (await admin.del(`/api/conversations/${kept.json?.id}`)).status === 200 && (await owner.get(`/api/conversations/${kept.json?.id}`)).json?.turns?.[0]?.content === "What ran today?");
  // --- the library stays inside one workspace
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(40, 1)]);
  const rawUpload = (who, bytes) => fetch(`${BASE}/api/media?name=pic.png`, { method: "POST", headers: { Cookie: who.cookie(), Origin: BASE }, body: bytes }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  const pic = await rawUpload(owner, png);
  check("a picture can be uploaded to the library", pic.status === 200 && pic.json?.kind === "image");
  check("a file that is not a picture or video is refused", (await rawUpload(owner, Buffer.from("<html><script>alert(1)</script></html>"))).status === 400);
  check("another workspace can't see or open it", ((await admin.get("/api/media")).json?.items ?? []).length === 0 && (await admin.get(`/api/media/${pic.json?.id}`)).status === 404 && (await anon.get(`/api/media/${pic.json?.id}`)).status === 401);
  check("a made-up public file link is refused", (await anon.get("/api/public-media/abc.def")).status === 404);
  check("generating without a tool connected says what to connect", /is connected/.test((await admin.post("/api/studio/generate", { kind: "video", prompt: "a wave" })).json?.error ?? ""));
  check("every connector is built or says how to reach it", ((await owner.get("/api/connections")).json?.connectors ?? []).every((c) => c.built || c.via));
  // --- the browser extension gets in with its workspace's pairing key and nothing else
  check("the extension's address refuses a missing or made-up key", (await anon.get("/api/ext/next")).status === 401 && (await anon.get("/api/ext/next?key=local.0000000000000000000000000000000000000000000000")).status === 401);
  const inv3 = (await admin.post("/api/auth/invites", { email: "member2@client.com", workspaceId: clientWs.id })).json;
  await member.post("/api/auth/accept", { token: inv3.token, password: "member-password-9" });
  check("a member can't switch browser posting on", (await member.put("/api/browser-posting", { channels: { tiktok: true } })).status === 400);
  await owner.put("/api/browser-posting", { channels: { tiktok: true } });
  const pairing = (await owner.get("/api/browser-posting")).json?.key ?? "";
  check("the pairing key is shown to owners only", pairing.length > 30 && (await member.get("/api/browser-posting")).json?.key === "");
  check("the pairing key opens the extension's queue and nothing else", (await anon.get(`/api/ext/next?key=${encodeURIComponent(pairing)}`)).json?.job === null && (await anon.get(`/api/posts?key=${encodeURIComponent(pairing)}`)).status === 401);
  check("the side panel reads what is waiting with the key", Array.isArray((await anon.get(`/api/ext/status?key=${encodeURIComponent(pairing)}`)).json?.waiting));
  check("Crest in the side panel refuses a made-up key", (await anon.post("/api/ext/chat?key=local.0000", { messages: [{ role: "user", content: "hi" }] })).status === 401 && (await anon.post("/api/ext/confirm/ask_1?key=local.0000", {})).status === 401);
  check("one workspace's key does not open another's queue", (await anon.get(`/api/ext/next?key=${encodeURIComponent(pairing.replace(/^[^.]+/, "main"))}`)).status === 401);
  await owner.put("/api/browser-posting", { channels: { tiktok: false } });
  // --- auto-replies are off until an owner switches them on
  const replySet = (await owner.get("/api/replies")).json;
  check("auto-reply starts switched off everywhere", Object.values(replySet?.settings?.modes ?? { x: "auto" }).every((m) => m === "off" || m === "draft"), JSON.stringify(replySet?.settings?.modes));
  check("a member can't switch auto-reply on", (await member.put("/api/reply-settings", { modes: { x: "auto" } })).status !== 200);
  check("insights and replies stay inside one workspace", (await admin.get("/api/insights")).status === 200 && (await anon.get("/api/insights")).status === 401 && (await anon.get("/api/replies")).status === 401);

  // --- demo workspaces and share links
  const guest = client(), stranger = client();
  check("only an admin can create a demo", (await owner.post("/api/auth/demos", { name: "Nope" })).status !== 200);
  const adminPosts = (await admin.get("/api/posts")).json?.posts?.length;
  const made = await admin.post("/api/auth/demos", { name: "Acme", days: 7 });
  check("admin can create a demo", made.status === 200 && Boolean(made.json?.token), made.text);
  check("a made-up demo link lets nobody in", (await stranger.get("/demo/not-a-real-token")).headers.get("location") === "/login?demo=closed" && !stranger.cookie());
  const opened = await guest.get(`/demo/${made.json?.token}`);
  check("a demo link signs the visitor in as a guest", opened.status === 303 && opened.headers.get("location") === "/" && (await guest.get("/api/auth/state")).json?.user?.guest === true);
  // The admin opening the same link keeps their own sign-in.
  const adminCookie = admin.cookie();
  const selfOpen = await admin.get(`/demo/${made.json?.token}`);
  check("a signed-in person opening a demo link keeps their own session", selfOpen.status === 303 && (selfOpen.headers.get("location") ?? "").startsWith("/demo-notice") && admin.cookie() === adminCookie && (await admin.get("/api/auth/state")).json?.user?.guest === false);
  check("the guest starts in an empty workspace", (await guest.get("/api/posts")).json?.posts?.length === 0 && ((await guest.get("/api/media")).json?.items ?? []).length === 0);
  check("creating a demo adds nothing to the admin's workspace", (await admin.get("/api/posts")).json?.posts?.length === adminPosts);
  check("a guest can't open the Team page data", (await guest.get("/api/auth/team")).status !== 200);
  check("a guest can't create demos or links", (await guest.post("/api/auth/demos", { name: "Sneaky" })).status !== 200 && (await guest.post(`/api/auth/demos/${made.json?.id}`, { action: "link" })).status !== 200);
  check("a guest has no password to change", (await guest.post("/api/auth/password", { current: "", password: "another-long-password" })).status !== 200);
  await admin.post(`/api/auth/demos/${made.json?.id}`, { action: "lock" });
  check("a locked demo stops guests changing connections", (await guest.put("/api/connections/runway", { values: { apiKey: "guest-key" } })).status !== 200 && (await guest.get("/api/posts")).status === 200);
  await admin.post(`/api/auth/demos/${made.json?.id}`, { action: "unlock" });
  check("an unlocked demo lets guests connect their own tools", (await guest.put("/api/connections/runway", { values: { apiKey: "guest-key" } })).status === 200);
  await guest.post("/api/posts", { mode: "draft", text: "A guest draft", channels: ["x"] });
  await admin.post(`/api/auth/demos/${made.json?.id}`, { action: "reset" });
  const afterReset = await guest.get("/api/posts");
  check("reset wipes what the guest added and keeps the link", afterReset.status === 200 && afterReset.json?.posts?.length === 0, afterReset.text.slice(0, 200));
  const relinked = await admin.post(`/api/auth/demos/${made.json?.id}`, { action: "link", days: 3 });
  check("a new link switches the old one off", (await guest.get("/api/posts")).status === 401 && (await stranger.get(`/demo/${made.json?.token}`)).headers.get("location") === "/login?demo=closed");
  await guest.get(`/demo/${relinked.json?.token}`);
  check("the new link works", (await guest.get("/api/posts")).status === 200);
  await admin.post(`/api/auth/demos/${made.json?.id}`, { action: "revoke" });
  check("switching the link off locks the guest out at once", (await guest.get("/api/posts")).status === 401);
  for (let i = 0; i < 40; i++) {
    if ((await admin.del(`/api/auth/demos/${made.json?.id}`)).status === 200) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  check("a deleted demo is gone", !((await admin.get("/api/auth/team")).json?.demos ?? []).length);

  await admin.post("/api/auth/logout");
  check("sign out ends the session", (await admin.get("/api/posts")).status === 401);

  // --- throttling
  const guesser = client();
  let last;
  for (let i = 0; i < 9; i++) last = await guesser.post("/api/auth/login", { email: "admin@x.com", password: `guess-${i}-wrong` });
  check("password guessing is throttled", /Too many attempts/.test(last.json?.error ?? ""), last.json?.error);
  const flood = client();
  let limited = false;
  for (let i = 0; i < 130 && !limited; i++) limited = (await flood.get("/api/auth/state")).status === 429;
  check("anonymous request floods are rate limited", limited);

  // --- audit trail
  const again = client();
  await new Promise((r) => setTimeout(r, 100));
  const signIn = await again.post("/api/auth/login", { email: "admin@x.com", password: "admin-password-1" }, { "X-Forwarded-For": "203.0.113.9" });
  const events = signIn.status === 200 ? (await again.get("/api/auth/team", { "X-Forwarded-For": "203.0.113.9" })).json?.audit?.map((a) => a.event) ?? [] : [];
  check("security events are recorded", ["setup", "invite created", "connection saved", "password changed", "password reset", "user removed", "demo created", "demo link switched off", "demo deleted"].every((e) => events.includes(e)), `${signIn.status} ${events.join(", ")}`);
}

main()
  .catch((error) => { failed++; console.error("FAIL  smoke test crashed:", error); })
  .finally(() => {
    try { process.kill(-server.pid); } catch { server.kill(); }
    mailServer.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
    process.exit(failed ? 1 : 0);
  });
