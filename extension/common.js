// Shared by every platform's page script.
var Ripple = (() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const send = (message) => chrome.runtime.sendMessage(message);
  const visible = (el) => Boolean(el && el.getClientRects().length);

  /** Waits until find() returns something, or gives up and returns null. */
  async function waitFor(find, ms = 30000, every = 400) {
    const end = Date.now() + ms;
    for (;;) {
      let found = null;
      try { found = find(); } catch (error) {}
      if (found) return found;
      if (Date.now() > end) return null;
      await sleep(every);
    }
  }
  /** The first visible element matching the selector whose own short text matches. */
  function byText(selector, pattern, root = document) {
    return [...root.querySelectorAll(selector)].find((el) => visible(el) && (el.textContent || "").trim().length < 80 && pattern.test((el.textContent || "").trim())) || null;
  }
  const enabled = (el) => Boolean(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true" && el.getAttribute("data-disabled") !== "true" && !el.hasAttribute("disabled");

  /** Fetches the job's video from Ripple, through the extension, in pieces. */
  async function getFile(job, progress) {
    const parts = [];
    const size = 3 * 1024 * 1024;
    for (let start = 0; start < job.file.size; start += size) {
      const end = Math.min(start + size, job.file.size) - 1;
      const got = await send({ type: "chunk", id: job.id, start, end });
      if (!got || got.error || !got.b64) throw new Error((got && got.error) || "The video could not be fetched from Ripple.");
      const text = atob(got.b64);
      const bytes = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
      parts.push(bytes);
      if (progress) progress(Math.round(((end + 1) / job.file.size) * 100));
    }
    return new File(parts, job.file.name, { type: job.file.type });
  }
  function giveFile(input, file) {
    const data = new DataTransfer();
    data.items.add(file);
    input.files = data.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  /** Replaces what is in an editable box with the text, the way typing would. */
  async function typeInto(el, text) {
    el.focus();
    document.execCommand("selectAll", false);
    document.execCommand("delete", false);
    await sleep(200);
    el.focus();
    const typed = document.execCommand("insertText", false, text);
    await sleep(200);
    if (!typed || !(el.textContent || el.value || "").trim()) {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }
  }

  let bar = null;
  /** A strip at the top of the page saying what Ripple is doing. */
  function show(text, tone = "") {
    if (window.top !== window) return;
    if (!bar) {
      bar = document.createElement("div");
      bar.style.cssText = "position:fixed;z-index:2147483647;top:0;left:0;right:0;padding:10px 16px;font:14px/1.4 system-ui,sans-serif;color:#fff;background:#0b7f7a;box-shadow:0 2px 8px rgba(0,0,0,.25)";
      document.documentElement.appendChild(bar);
    }
    bar.style.background = tone === "bad" ? "#b3261e" : tone === "wait" ? "#8a5a00" : "#0b7f7a";
    bar.textContent = `Ripple: ${text}`;
    send({ type: "status", text }).catch(() => {});
  }

  /**
   * Runs one platform's upload. `steps` gets the job and returns { url, videoId } when the post is
   * out, or null when this frame has no upload box (another frame may). Anything thrown is reported
   * to Ripple as the reason the post failed.
   */
  async function start(steps) {
    const asked = await send({ type: "job" }).catch(() => null);
    const job = asked && asked.job;
    if (!job || asked.claimed) return;
    try {
      const out = await steps(job);
      if (out) {
        show("Posted.");
        await send({ type: "done", ok: true, url: out.url || "", videoId: out.videoId || "" });
      } else if (window.top === window) {
        // No upload box in this frame. If no other frame took the job either, say so.
        await sleep(15000);
        const again = await send({ type: "job" }).catch(() => null);
        if (again && again.job && !again.claimed) throw new Error("The upload box was not found on this page. Check you are signed in, and that the page looks normal.");
      }
    } catch (error) {
      const text = String((error && error.message) || error);
      show(text, "bad");
      await send({ type: "done", ok: false, error: text }).catch(() => {});
    }
  }
  const claim = async () => { const got = await send({ type: "claim" }); return Boolean(got && got.ok); };

  return { sleep, waitFor, byText, enabled, visible, getFile, giveFile, typeInto, show, start, claim };
})();
