// Facebook's reel composer: pick the video, step through to the description, publish.
// It posts as whichever profile is active in this browser: switch into the Page first to post as the Page.
Ripple.start(async (job) => {
  const { sleep, waitFor, byText, enabled, visible, getFile, giveFile, typeInto, show, claim } = Ripple;
  if (!job.file) throw new Error("Facebook needs a video.");

  const input = await waitFor(() => document.querySelector('input[type="file"][accept*="video"]') || document.querySelector('input[type="file"]'), 60000);
  if (!input || !(await claim())) return null;
  show("Fetching the video from Ripple…");
  const file = await getFile(job, (pct) => show(`Fetching the video from Ripple… ${pct}%`));
  giveFile(input, file);
  show("Preparing the reel on Facebook…");

  const describe = () => document.querySelector('[contenteditable="true"][aria-label*="describe" i]') || [...document.querySelectorAll('[contenteditable="true"][role="textbox"]')].find(visible);
  const button = (pattern) => byText('div[role="button"], button', pattern);
  const end = Date.now() + 4 * 60000;
  while (!describe() && Date.now() < end) {
    const next = button(/^next$/i);
    if (next && enabled(next)) next.click();
    await sleep(1500);
  }
  const editor = describe();
  if (!editor) throw new Error("Facebook never reached the description step after the video was chosen. It may have refused the video.");
  await sleep(600);
  await typeInto(editor, job.text);
  await sleep(600);

  const publish = () => button(/^(publish|post|share now|share reel)$/i);
  const ready = await waitFor(() => (enabled(publish()) ? publish() : null), 15 * 60000, 1000);
  if (!ready) throw new Error("Facebook kept the Publish button off, so the video may not have finished uploading.");
  await sleep(1500);
  const started = location.pathname;
  const posted = () => byText("span,div,h1,h2,h3", /reel (is|was|has been) (published|posted|shared|processing|being processed)|your reel is|we.ll (let you know|notify you)/i) || (location.pathname !== started && !location.pathname.includes("/reels/create") ? true : null);
  if (job.auto) {
    show("Publishing…");
    publish().click();
    if (!(await waitFor(posted, 5 * 60000, 1000))) throw new Error("Publish was pressed, but Facebook did not confirm it. Check the Page before retrying, so it does not go out twice.");
  } else {
    show("Ready. Check it over and press Publish.", "wait");
    if (!(await waitFor(posted, 30 * 60000, 1500))) throw new Error("The reel was filled in but Publish was not pressed within 30 minutes.");
  }
  return { url: "" };
});
