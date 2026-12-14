// Instagram on the web: Create, pick the video, step through to the caption, share it as a reel.
Ripple.start(async (job) => {
  const { sleep, waitFor, byText, enabled, visible, getFile, giveFile, typeInto, show, claim } = Ripple;
  if (!job.file) throw new Error("Instagram needs a video.");

  const createButton = () => {
    const icon = document.querySelector('svg[aria-label="New post"], svg[aria-label="Create"]');
    return (icon && icon.closest('a, [role="link"], [role="button"], button')) || byText("a span, div[role='button'] span", /^create$/i);
  };
  const create = await waitFor(createButton, 60000);
  if (!create || !(await claim())) return null;
  create.click();
  await sleep(1200);
  // Some accounts get a small menu first: Post, Live video, Ad.
  const asPost = byText("a span, div[role='button'] span, span", /^post$/i);
  if (asPost && !document.querySelector('div[role="dialog"] input[type="file"]')) { asPost.click(); await sleep(800); }

  const dialog = () => [...document.querySelectorAll('div[role="dialog"]')].filter(visible).pop() || document;
  const input = await waitFor(() => dialog().querySelector('input[type="file"]') || document.querySelector('form input[type="file"]'), 20000);
  if (!input) throw new Error("Instagram did not open its new-post box. Check you are signed in.");
  show("Fetching the video from Ripple…");
  const file = await getFile(job, (pct) => show(`Fetching the video from Ripple… ${pct}%`));
  giveFile(input, file);
  show("Preparing the reel on Instagram…");

  const caption = () => dialog().querySelector('[contenteditable="true"][aria-label*="caption" i]') || [...dialog().querySelectorAll('[contenteditable="true"]')].find(visible) || dialog().querySelector('textarea[aria-label*="caption" i]');
  const press = (pattern) => { const b = byText('div[role="button"], button', pattern, dialog()); if (b && enabled(b)) { b.click(); return true; } return false; };
  // Crop, then edit, then the caption: Next until the caption box shows. An "OK" clears the notice that videos are shared as reels.
  const end = Date.now() + 4 * 60000;
  while (!caption() && Date.now() < end) {
    if (byText("h2,h3,span,div", /couldn.t|could not|isn.t supported|try again/i, dialog())) throw new Error("Instagram refused the video. It may be too long, too large or the wrong shape for a reel.");
    if (!press(/^ok$/i)) press(/^next$/i);
    await sleep(1500);
  }
  const editor = caption();
  if (!editor) throw new Error("Instagram never reached the caption step after the video was chosen.");
  await sleep(600);
  await typeInto(editor, job.text);
  await sleep(600);

  const share = () => byText('div[role="button"], button', /^share$/i, dialog());
  if (!(await waitFor(() => (enabled(share()) ? share() : null), 60000))) throw new Error("Instagram did not offer a Share button.");
  const shared = () => byText("h1,h2,h3,span,div", /(reel|post|video) (has been|was) shared/i);
  const failed = () => byText("h1,h2,h3,span,div", /(couldn.t|could not) be shared|something went wrong/i);
  const outcome = async (ms) => { const got = await waitFor(() => shared() || failed(), ms, 1000); if (got && failed()) throw new Error("Instagram said the reel could not be shared."); return got; };
  if (job.auto) {
    show("Sharing… Instagram uploads the video now, which can take a few minutes.");
    share().click();
    if (!(await outcome(15 * 60000))) throw new Error("Share was pressed, but Instagram did not confirm it. Check your profile before retrying, so it does not go out twice.");
  } else {
    show("Ready. Check it over and press Share.", "wait");
    if (!(await outcome(30 * 60000))) throw new Error("The reel was filled in but Share was not pressed within 30 minutes.");
  }
  return { url: "" };
});
