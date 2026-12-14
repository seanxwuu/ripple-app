// Ripple Poster: asks Ripple once a minute for a post to send, opens the
// platform's upload page in a tab, and lets the page script do the upload.
// Nothing is kept here but the pairing code and the job in progress.

const UPLOAD_PAGE = {
  tiktok: "https://www.tiktok.com/tiktokstudio/upload?from=upload",
  youtube: "https://www.youtube.com/upload",
  x: "https://x.com/compose/post",
  instagram: "https://www.instagram.com/",
  facebook: "https://www.facebook.com/reels/create",
};
const NAMES = { tiktok: "TikTok", youtube: "YouTube", x: "X", instagram: "Instagram", facebook: "Facebook" };
const TOO_LONG = 25 * 60 * 1000;

const local = (keys) => chrome.storage.local.get(keys);
const session = chrome.storage.session;

async function api(path, init = {}) {
  const { site, key } = await local(["site", "key"]);
  if (!site || !key) throw new Error("Not paired with Ripple yet.");
  const join = path.includes("?") ? "&" : "?";
  const res = await fetch(`${site}/api/ext/${path}${join}key=${encodeURIComponent(key)}`, init);
  return res;
}
const say = (status) => chrome.storage.local.set({ status, statusAt: Date.now() });

async function finish(outcome) {
  const { active } = await session.get("active");
  if (!active) return;
  await session.remove("active");
  try {
    await api("done", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: active.job.id, ...outcome }) });
  } catch (error) {
    // Ripple offers the job again later if it never hears back.
  }
  await say(outcome.ok ? `Posted to ${NAMES[active.job.channel]}.` : `${NAMES[active.job.channel]}: ${outcome.error}`);
  if (outcome.ok && active.job.auto) setTimeout(() => chrome.tabs.remove(active.tabId).catch(() => {}), 4000);
}

async function poll() {
  const { active } = await session.get("active");
  if (active) {
    if (Date.now() - active.startedAt < TOO_LONG) return;
    await finish({ ok: false, error: "The upload took too long and was stopped. Check the platform before retrying, in case it went out." });
  }
  let res;
  try {
    res = await api("next");
  } catch (error) {
    return say(String(error.message || error));
  }
  if (res.status === 401) return say("Ripple does not recognise this pairing code. Copy it again from Connections.");
  if (!res.ok) return say(`Ripple answered ${res.status}.`);
  const { job } = await res.json();
  if (!job) return say("Paired. Nothing waiting.");
  const tab = await chrome.tabs.create({ url: UPLOAD_PAGE[job.channel], active: true });
  await session.set({ active: { job, tabId: tab.id, startedAt: Date.now(), claimed: false } });
  await say(`Posting to ${NAMES[job.channel]}…`);
}

// The icon opens Ripple in the browser's side panel, beside whatever page is showing.
try { chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true })?.catch(() => {}); } catch (error) { /* a browser without side panels */ }
chrome.runtime.onInstalled.addListener(() => chrome.alarms.create("poll", { periodInMinutes: 1 }));
chrome.runtime.onStartup.addListener(() => chrome.alarms.create("poll", { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === "poll") poll(); });

// A sign-in page instead of the upload page means the browser is not signed in.
chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  if (!change.url) return;
  const { active } = await session.get("active");
  if (!active || active.tabId !== tabId) return;
  if (/accounts\.google\.com|tiktok\.com\/login|\/signup|\/i\/flow\/login|instagram\.com\/accounts\/login|facebook\.com\/login/.test(change.url)) await finish({ ok: false, error: `This browser is not signed in to ${NAMES[active.job.channel]}. Sign in there and retry the post in Ripple.` });
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { active } = await session.get("active");
  if (active && active.tabId === tabId) await finish({ ok: false, error: "The upload tab was closed before the post finished. Check the platform before retrying, in case it went out." });
});

async function chunk(message) {
  const res = await api(`media/${encodeURIComponent(message.id)}`, { headers: { Range: `bytes=${message.start}-${message.end}` } });
  if (!res.ok) return { error: `Ripple answered ${res.status} for the video.` };
  const bytes = new Uint8Array(await res.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return { b64: btoa(text) };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  (async () => {
    const { active } = await session.get("active");
    const mine = active && sender.tab && sender.tab.id === active.tabId;
    if (message.type === "poll") { await poll(); return {}; }
    if (message.type === "job") return { job: mine ? active.job : null, claimed: mine ? active.claimed : false };
    if (!mine) return {};
    if (message.type === "claim") { if (active.claimed) return { ok: false }; await session.set({ active: { ...active, claimed: true } }); return { ok: true }; }
    if (message.type === "chunk") return chunk(message);
    if (message.type === "status") { await say(message.text); return {}; }
    if (message.type === "done") {
      await finish({ ok: message.ok === true, url: message.url, videoId: message.videoId, error: message.error });
      // Straight on to the next one, if another platform of the same post is waiting.
      setTimeout(poll, 5000);
      return {};
    }
    return {};
  })().then(respond, (error) => respond({ error: String(error.message || error) }));
  return true;
});
