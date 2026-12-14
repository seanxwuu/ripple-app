// The Ripple side panel. It sits beside whatever page is open and has two sides:
// Posts shows what is waiting to go out through this browser; Crest is the
// assistant from Ripple, told which page you are looking at.
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const bg = (message) => chrome.runtime.sendMessage(message).catch((e) => ({ error: e?.message || "The extension did not answer." }));
const NAMES = { tiktok: "TikTok", youtube: "YouTube", x: "X", instagram: "Instagram", facebook: "Facebook" };

const state = { view: "posts", paired: false, site: "", key: "", info: null, infoError: "", page: { url: "", title: "" }, turns: [], followups: [], asking: false, files: [], run: 0, hints: [], hintAt: 0, hint: "", stop: null };

/** Ripple, asked directly from the panel: an answer from Crest can take longer than the background part may wait. */
async function ripple(path, body, signal) {
  if (!state.paired) throw new Error("Connect this browser to Ripple first, under the ⚙ at the top.");
  let res;
  try {
    res = await fetch(`${state.site}/api/ext/${path}`, { method: body === undefined ? "GET" : "POST", headers: { "x-ripple-key": state.key, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    throw new Error(`Could not reach Ripple at ${state.site.replace(/^https?:\/\//, "")}.`);
  }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `Ripple answered ${res.status}.`);
  return out;
}

// ---------- look ----------
async function applyTheme() {
  const { theme = "system" } = await chrome.storage.local.get("theme");
  if (theme === "light" || theme === "dark") document.documentElement.setAttribute("data-theme", theme); else document.documentElement.removeAttribute("data-theme");
  for (const b of $("theme").querySelectorAll("button")) b.classList.toggle("on", b.dataset.theme === theme);
}
$("theme").addEventListener("click", async (e) => { const b = e.target.closest("button"); if (b) { await chrome.storage.local.set({ theme: b.dataset.theme }); applyTheme(); } });

// ---------- which side is showing ----------
function show(view) {
  state.view = view;
  for (const id of ["posts", "crest", "settings"]) $(id).hidden = id !== view;
  for (const b of document.querySelectorAll(".top .seg button")) b.classList.toggle("on", b.dataset.view === view);
  $("gear").classList.toggle("on", view === "settings");
  chrome.storage.local.set({ view: view === "settings" ? "posts" : view });
  if (view === "crest") { drawChat(); $("question").focus(); }
}
document.querySelector(".top .seg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) show(b.dataset.view); });
$("gear").addEventListener("click", () => show(state.view === "settings" ? "posts" : "settings"));

// ---------- the page beside the panel ----------
async function look() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  state.page = { url: tab?.url ?? "", title: tab?.title ?? "" };
  if (state.view === "crest" && !state.turns.length) drawChat();
}
const onPlatform = () => { const u = state.page.url; return /tiktok\.com/.test(u) ? "TikTok" : /youtube\.com/.test(u) ? "YouTube" : /instagram\.com/.test(u) ? "Instagram" : /facebook\.com/.test(u) ? "Facebook" : /\/\/(x|twitter)\.com/.test(u) ? "X" : ""; };

// ---------- Posts ----------
const STATUS = { posted: ["Posted", "ok"], failed: ["Failed", "bad"], posting: ["Posting", ""], scheduled: ["Scheduled", ""], draft: ["Draft", ""], approval: ["Needs approval", ""], partial: ["Partly posted", "bad"] };
function drawPosts() {
  const info = state.info;
  $("open").hidden = !state.paired;
  if (state.paired) $("open").href = `${state.site}/posts`;
  $("check").disabled = !state.paired;
  if (!state.paired) {
    $("waiting").innerHTML = `<p class="muted">Connect this browser to Ripple first, under the ⚙ at the top.</p>`;
    $("recent").innerHTML = "";
    return;
  }
  if (!info) {
    $("waiting").innerHTML = `<p class="muted ${state.infoError ? "bad" : ""}">${esc(state.infoError || "Loading…")}</p>`;
    $("recent").innerHTML = "";
    return;
  }
  const on = Object.entries(info.channels ?? {}).filter(([, v]) => v).map(([k]) => NAMES[k] ?? k);
  $("waiting").innerHTML = info.waiting.length
    ? info.waiting.map((j) => `<div class="job"><b>${esc(NAMES[j.channel] ?? j.channel)}</b><span>${esc(j.title || "Untitled")}</span><small>${j.started ? "in progress" : "waiting"}</small></div>`).join("")
    : `<p class="muted">${on.length ? `Nothing waiting. Posts you approve in Ripple for ${esc(on.length > 1 ? `${on.slice(0, -1).join(", ")} and ${on.at(-1)}` : on[0])} come here and go out from this browser${info.auto ? "" : ", stopping before the Post button for you to press"}.` : "Browser posting is switched off for every platform. Switch it on in Ripple under Connections, Post through my browser."}</p>`;
  $("recent").innerHTML = info.recent.length
    ? info.recent.map((p) => { const [label, tone] = STATUS[p.status] ?? [p.status, ""]; return `<div class="job"><span>${esc(p.title)}</span><small class="${tone}">${esc(label)}</small></div>`; }).join("")
    : `<p class="muted">No posts yet.</p>`;
}
async function drawNow() {
  const { status = "", statusAt = 0 } = await chrome.storage.local.get(["status", "statusAt"]);
  const n = $("now");
  n.hidden = !status || !state.paired;
  n.textContent = status ? `${status}${statusAt ? ` · ${new Date(statusAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}` : "";
  n.classList.toggle("bad", /not recognise|could not|not signed in|too long|closed before|answered \d/i.test(status));
}
let infoSeen = "";
async function loadInfo() {
  if (!state.paired) { state.info = null; infoSeen = ""; return drawPosts(); }
  try {
    const info = await ripple("status");
    state.infoError = "";
    const seen = JSON.stringify(info);
    if (seen === infoSeen && state.info) return;
    infoSeen = seen;
    state.info = info;
  } catch (e) {
    state.infoError = e.message;
    state.info = null;
  }
  drawPosts();
  drawChat();
}
/** The refresh button: ask Ripple for anything waiting, fetch the lists again, and read the page again. */
async function refreshAll() {
  const b = $("reload");
  if (b.classList.contains("spin")) return;
  b.classList.add("spin");
  try { await Promise.all([state.paired ? bg({ type: "poll" }) : null, look(), new Promise((r) => setTimeout(r, 500))]); await loadInfo(); await drawNow(); } finally { b.classList.remove("spin"); }
}
$("reload").addEventListener("click", refreshAll);
$("check").addEventListener("click", refreshAll);
const quietly = () => { if (document.visibilityState === "visible" && state.paired) loadInfo(); };
setInterval(quietly, 12000);
document.addEventListener("visibilitychange", quietly);
window.addEventListener("focus", quietly);

// ---------- Crest ----------
/** Bold, lists and code from the assistant's plain text, with everything else escaped. */
function formatted(text) {
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${i}</li>`).join("")}</${list.tag}>`); list = null; } };
  for (const raw of String(text).split("\n")) {
    const line = raw.trim();
    const bullet = /^[-*•]\s+(.*)$/.exec(line), numbered = /^\d+[.)]\s+(.*)$/.exec(line), heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (bullet || numbered) { const tag = bullet ? "ul" : "ol"; if (list?.tag !== tag) { close(); list = { tag, items: [] }; } list.items.push(inline((bullet ?? numbered)[1])); continue; }
    close();
    if (!line) continue;
    out.push(heading ? `<p><b>${inline(heading[1])}</b></p>` : `<p>${inline(line)}</p>`);
  }
  close();
  return out.join("");
}
/** What Crest is told about the page: its title and address. Pages of the browser itself are left out. */
const pageNote = () => (/^https?:\/\//.test(state.page.url) ? `Page: ${state.page.title} (${state.page.url})` : "");
const STARTERS = () => (onPlatform()
  ? [`Write a caption and hashtags for a ${onPlatform()} video`, "What is lined up to post?", "What has worked best lately?"]
  : ["Make a video from an idea", "What is lined up to post?", "What has worked best lately?"]);
const WAIT = '<div class="bubble wait"><span class="rings"><i></i><i></i><i></i></span><span>Crest is working…</span></div>';
function drawChat() {
  const box = $("chat");
  const ready = state.paired && state.info?.crest !== false;
  const turn = (t, i) => {
    if (t.role === "user") return `<div class="bubble user">${esc(t.shown ?? t.content).replace(/\n/g, "<br>") || "Sent attachments"}${(t.files ?? []).map((f) => `<span class="file">${esc(f)}</span>`).join("")}${i === lastAsk() ? '<button type="button" class="edit" data-edit>Edit</button>' : ""}</div>`;
    const did = (t.actions ?? []).map((a) => (a.href && state.site ? `<a class="did" href="${esc(state.site + a.href)}" target="_blank" rel="noreferrer">${esc(a.summary)} →</a>` : `<span class="did">${esc(a.summary)}</span>`)).join("");
    const asks = (t.confirms ?? []).map((c) => `<div class="confirm"><b>${esc(c.summary)}</b>${c.answer ? `<span class="muted">${esc(c.answer)}</span>` : `${c.detail && !/^(GET|POST|PUT|DELETE) /.test(c.detail) ? `<span class="muted">${esc(c.detail)}</span>` : ""}<div class="row"><button type="button" class="go small" data-confirm="${esc(c.id)}" data-turn="${i}">Go ahead</button><button type="button" class="btn" data-decline="${esc(c.id)}" data-turn="${i}">Don't</button></div>`}</div>`).join("");
    return `<div class="bubble">${formatted(t.content)}${did}${asks}</div>`;
  };
  box.innerHTML = state.turns.length
    ? state.turns.map(turn).join("") + (state.asking ? WAIT : "")
    : `<div class="empty">${!state.paired ? "Connect this browser to Ripple first, under the ⚙ at the top." : state.info?.crest === false ? "Crest needs a brain first. Connect one in Ripple under Connections, Brain." : "Crest is the assistant from your Ripple workspace. Ask it to make a video, write a caption, line up a post or tell you what is working."}</div>`;
  box.scrollTop = box.scrollHeight;
  const chips = state.asking || !ready ? [] : state.turns.length ? state.followups : STARTERS();
  $("chips").innerHTML = chips.map((c) => `<button type="button" class="chip">${esc(c)}</button>`).join("");
  $("send").disabled = !state.asking && !ready;
  $("send").textContent = state.asking ? "Stop" : "Send";
  $("fresh").hidden = !state.turns.length;
  state.hints = chips;
  drawHint();
  $("files").innerHTML = state.files.map((f, i) => `<span class="file">${f.image ? "Image" : "File"} · ${esc(f.name)}<button type="button" data-drop="${i}" aria-label="Remove ${esc(f.name)}">×</button></span>`).join("");
}
function drawHint() {
  const hint = state.hints?.length ? state.hints[state.hintAt % state.hints.length] : "";
  state.hint = hint;
  $("question").placeholder = state.asking ? "Crest is working…" : hint ? `${hint}   ·   Tab to use` : "Ask Crest…";
}
setInterval(() => { if (!$("question").value && !state.asking) { state.hintAt++; drawHint(); } }, 3600);
// The last question can be taken back to change it, as in the app.
const lastAsk = () => (state.asking ? -1 : state.turns.map((t) => t.role).lastIndexOf("user"));
const askNote = (text) => { $("ask-note").hidden = !text; $("ask-note").textContent = text || ""; };

// ---------- attachments: pictures are shown to Crest, files are read into the message ----------
const TEXT_LIMIT = 20000;
const readText = (file) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsText(file); });
async function readImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const type = file.type === "image/png" && file.size < 1500000 ? "image/png" : "image/jpeg";
  return { type, data: canvas.toDataURL(type, 0.85).split(",")[1] };
}
async function addFiles(files) {
  askNote("");
  for (const file of files) {
    if (state.files.length >= 6) { askNote("Up to 6 files per message."); break; }
    const ext = (file.name || "").toLowerCase().split(".").pop();
    try {
      if (/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
        if (state.files.filter((f) => f.image).length >= 4) throw new Error("Up to 4 pictures per message.");
        state.files.push({ name: file.name || "pasted picture", image: await readImage(file) });
      } else if (file.type.startsWith("text/") || ["csv", "txt", "md", "json", "tsv", "xml", "yaml", "yml"].includes(ext)) state.files.push({ name: file.name, text: await readText(file) });
      else throw new Error(`${file.name}: that kind of file can't be read here. Pictures and text files work. Videos go in through the Studio in Ripple.`);
    } catch (e) { askNote(e.message); }
  }
  drawChat();
}
$("attach").addEventListener("click", () => $("pick").click());
$("pick").addEventListener("change", (e) => { addFiles([...e.target.files]); e.target.value = ""; });
$("files").addEventListener("click", (e) => { const b = e.target.closest("[data-drop]"); if (b) { state.files.splice(Number(b.dataset.drop), 1); drawChat(); } });
$("question").addEventListener("paste", (e) => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); addFiles(files); } });
$("ask").addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); $("ask").classList.add("dropping"); } });
$("ask").addEventListener("dragleave", () => $("ask").classList.remove("dropping"));
$("ask").addEventListener("drop", (e) => { e.preventDefault(); $("ask").classList.remove("dropping"); addFiles([...e.dataTransfer.files]); });
$("chat").addEventListener("click", async (e) => {
  const yes = e.target.closest("[data-confirm]"), no = e.target.closest("[data-decline]");
  if (yes || no) {
    const b = yes ?? no, id = b.dataset.confirm ?? b.dataset.decline;
    const ask = state.turns[Number(b.dataset.turn)]?.confirms?.find((c) => c.id === id);
    if (!ask) return;
    b.disabled = true;
    try { const out = await ripple(`confirm/${encodeURIComponent(id)}`, { accept: Boolean(yes) }); ask.answer = out.declined ? "Not done." : "Done."; } catch (error) { ask.answer = error.message; }
    keep(); drawChat(); loadInfo();
    return;
  }
  if (!e.target.closest("[data-edit]")) return;
  const at = lastAsk(), turn = state.turns[at];
  if (!turn) return;
  state.turns = state.turns.slice(0, at); state.followups = [];
  $("question").value = turn.shown ?? turn.content;
  keep(); drawChat(); $("question").focus();
});
// Pictures are not kept between visits: they are large, and Crest has already seen them.
const keep = () => chrome.storage.local.set({ chat: state.turns.slice(-40).map(({ images, ...t }) => t) });
async function askCrest(text) {
  const question = text.trim();
  const files = state.files;
  if ((!question && !files.length) || state.asking || !state.paired) return;
  const notes = files.filter((f) => f.text !== undefined).map((f) => `[Attached file "${f.name}"${f.text.length > TEXT_LIMIT ? `, first ${TEXT_LIMIT.toLocaleString()} characters` : ""}]\n${f.text.slice(0, TEXT_LIMIT)}`);
  const images = files.filter((f) => f.image).map((f) => f.image);
  state.turns.push({ role: "user", content: [question || "Take a look at what I attached.", ...notes].join("\n\n"), shown: question, files: files.map((f) => f.name), ...(images.length ? { images } : {}) });
  const run = ++state.run;
  state.asking = true; state.followups = []; state.files = []; $("question").value = ""; askNote(""); drawChat();
  const sending = state.turns.slice(-20).map(({ role, content, images }, n, all) => ({ role, content, ...(n === all.length - 1 && images ? { images } : {}) }));
  const stop = new AbortController();
  state.stop = stop;
  let out;
  try { out = await ripple("chat", { messages: sending, page: pageNote(), lang: navigator.language?.slice(0, 2) ?? "" }, stop.signal); } catch (e) { out = { error: e?.name === "AbortError" ? "stopped" : e.message }; }
  // Stopped meanwhile: the answer is dropped.
  if (run !== state.run) return;
  state.asking = false;
  if (out.error) state.turns.push({ role: "assistant", content: `Could not reach Crest: ${out.error}` });
  else { state.turns.push({ role: "assistant", content: out.reply || "No answer came back.", actions: out.actions ?? [], confirms: out.confirms ?? [] }); state.followups = out.followups ?? []; }
  keep();
  drawChat();
  loadInfo();
}
// Stop: the question comes back out and goes into the box to change.
function stopAsking() {
  const at = state.turns.map((t) => t.role).lastIndexOf("user"), turn = state.turns[at];
  state.run++; state.asking = false; state.stop?.abort();
  if (turn) { state.turns = state.turns.slice(0, at); if (!$("question").value) $("question").value = turn.shown ?? ""; }
  keep(); drawChat();
}
$("ask").addEventListener("submit", (e) => { e.preventDefault(); if (state.asking) stopAsking(); else askCrest($("question").value); });
$("question").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); askCrest($("question").value); } else if (e.key === "Tab" && !e.shiftKey && !$("question").value && state.hint) { e.preventDefault(); $("question").value = state.hint; } });
$("chips").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) askCrest(c.textContent); });
$("fresh").addEventListener("click", () => { state.run++; state.asking = false; state.stop?.abort(); state.turns = []; state.followups = []; state.files = []; askNote(""); chrome.storage.local.remove("chat"); drawChat(); });

// ---------- Connection ----------
const line = (ok, text) => `<div class="line"><span class="dot ${ok === true ? "ok" : ok === false ? "bad" : ""}"></span><span>${esc(text)}</span></div>`;
async function connection() {
  const { site = "", key = "", status = "", statusAt = 0 } = await chrome.storage.local.get(["site", "key", "status", "statusAt"]);
  const was = state.paired;
  state.site = String(site).replace(/\/+$/, ""); state.key = key;
  state.paired = Boolean(site && key);
  $("pair").hidden = state.paired;
  $("paired").hidden = !state.paired;
  if (state.paired) {
    const bad = /not recognise|could not|answered \d/i.test(status);
    $("lines").innerHTML = line(true, `Paired with ${state.site.replace(/^https?:\/\//, "")}`) + (status ? line(!bad, status) : "") + (statusAt ? `<p class="muted">Last checked ${new Date(statusAt).toLocaleTimeString()}.</p>` : "");
  }
  await drawNow();
  if (state.paired !== was) { await loadInfo(); drawChat(); }
}
$("connect").onclick = async () => {
  $("pair-note").textContent = "";
  // The code is the site's address and the workspace's key, joined by "#".
  const code = $("code").value.trim();
  const at = code.indexOf("#");
  let site = "";
  try { site = new URL(code.slice(0, at)).origin; } catch (error) { /* not an address */ }
  const key = at > 0 ? code.slice(at + 1).trim() : "";
  if (!site || !key) { $("pair-note").textContent = "That is not a pairing code. Copy the whole code from Ripple."; return; }
  await chrome.storage.local.set({ site, key, status: "", statusAt: 0 });
  $("code").value = "";
  await chrome.alarms.create("poll", { periodInMinutes: 1 });
  await connection();
  await bg({ type: "poll" });
  await connection();
  show("posts");
};
$("again").onclick = refreshAll;
$("unpair").onclick = async () => { const { theme } = await chrome.storage.local.get("theme"); await chrome.storage.local.clear(); if (theme) await chrome.storage.local.set({ theme }); state.turns = []; state.info = null; await connection(); drawPosts(); drawChat(); };
// The keys that open Ripple, as the browser has them now (they can be changed, or taken by another extension).
chrome.commands?.getAll?.().then((all) => {
  const keys = all.find((c) => c.name === "_execute_action")?.shortcut ?? "";
  $("shortcut").textContent = keys ? `Press ${keys} on any page to open Ripple.` : "No shortcut is set. Choose one at chrome://extensions/shortcuts.";
}).catch(() => {});
$("version").textContent = `version ${chrome.runtime.getManifest().version}`;

// ---------- keeping up ----------
let again = 0;
const refresh = () => { clearTimeout(again); again = setTimeout(look, 250); };
chrome.tabs.onActivated?.addListener(refresh);
chrome.tabs.onUpdated?.addListener((id, change) => { if (change.status === "complete") refresh(); });
chrome.storage.onChanged.addListener((changes) => { if (changes.site || changes.key || changes.status) connection().then(() => { if (changes.status) loadInfo(); }); if (changes.theme) applyTheme(); });

(async () => {
  await applyTheme();
  const { chat = [], view = "posts" } = await chrome.storage.local.get(["chat", "view"]);
  state.turns = Array.isArray(chat) ? chat : [];
  await connection();
  await look();
  show(!state.paired ? "settings" : view === "crest" ? "crest" : "posts");
  await loadInfo();
  drawPosts();
  drawChat();
})();
