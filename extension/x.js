// X's compose box: attach the file if there is one, write the post, send it.
Ripple.start(async (job) => {
  const { sleep, waitFor, byText, enabled, getFile, giveFile, typeInto, show, claim } = Ripple;

  const box = () => document.querySelector('[data-testid="tweetTextarea_0"]') || document.querySelector('[role="textbox"][contenteditable="true"]');
  const editor = await waitFor(box, 60000);
  if (!editor || !(await claim())) return null;

  if (job.file) {
    const input = await waitFor(() => document.querySelector('input[data-testid="fileInput"]') || document.querySelector('input[type="file"]'), 20000);
    if (!input) throw new Error("X did not show a way to attach a file. Check you are signed in.");
    show("Fetching the file from Ripple…");
    const file = await getFile(job, (pct) => show(`Fetching the file from Ripple… ${pct}%`));
    giveFile(input, file);
    show("Uploading to X…");
    const attached = await waitFor(() => document.querySelector('[data-testid="attachments"]'), 120000);
    if (!attached) throw new Error("X did not take the file. It may be too long or too large for this account.");
  }
  await sleep(800);
  await typeInto(box(), job.text);

  const button = () => document.querySelector('[data-testid="tweetButton"]') || document.querySelector('[data-testid="tweetButtonInline"]');
  const ready = await waitFor(() => (enabled(button()) ? button() : null), 15 * 60000, 1000);
  if (!ready) throw new Error("X kept the Post button off. The text may be over the limit for this account, or the video never finished uploading.");
  await sleep(1500);

  // X says "Your post was sent" in a toast with a link to it, and the compose box closes.
  const sent = () => {
    const toast = document.querySelector('[data-testid="toast"]');
    const link = toast && toast.querySelector('a[href*="/status/"]');
    if (link) return { url: link.href };
    if (toast && /sent|posted/i.test(toast.textContent || "")) return { url: "" };
    return !location.pathname.includes("/compose/") && !box() ? { url: "" } : null;
  };
  let out;
  if (job.auto) {
    show("Posting…");
    button().click();
    out = await waitFor(sent, 3 * 60000, 500);
    if (!out) throw new Error("Post was pressed, but X did not confirm it. Check your profile before retrying, so it does not go out twice.");
  } else {
    show("Ready. Check it over and press Post.", "wait");
    out = await waitFor(sent, 30 * 60000, 800);
    if (!out) throw new Error("The post was filled in but Post was not pressed within 30 minutes.");
  }
  const id = (out.url.match(/status\/(\d+)/) || [])[1] || "";
  return { url: out.url, videoId: id };
});
