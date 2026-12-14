// TikTok Studio's upload page: pick the file, write the caption, post.
Ripple.start(async (job) => {
  const { sleep, waitFor, byText, enabled, visible, getFile, giveFile, typeInto, show, claim } = Ripple;

  const input = await waitFor(() => document.querySelector('input[type="file"]'), 60000);
  if (!input || !(await claim())) return null;

  show("Fetching the video from Ripple…");
  const file = await getFile(job, (pct) => show(`Fetching the video from Ripple… ${pct}%`));
  giveFile(input, file);
  show("Uploading to TikTok…");

  const editor = await waitFor(() => [...document.querySelectorAll('[contenteditable="true"]')].find(visible), 180000);
  if (!editor) throw new Error("TikTok did not show the caption box after the file was chosen. It may have refused the video.");
  await sleep(2000);
  await typeInto(editor, job.text);
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

  // Label AI-made video where TikTok offers the switch. Best effort: the post goes ahead without it.
  if (job.aiMade) {
    try {
      const more = byText("div,span,button", /^show more$/i);
      if (more) { more.click(); await sleep(800); }
      const label = byText("div,span,label", /^ai-generated content$/i);
      const toggle = label && (label.closest("div")?.parentElement?.querySelector('[role="switch"], input[type="checkbox"]'));
      if (toggle && toggle.getAttribute("aria-checked") !== "true" && !toggle.checked) {
        toggle.click();
        await sleep(600);
        const agree = byText("button", /^turn on$/i);
        if (agree) agree.click();
      }
    } catch (error) {}
  }

  const postButton = () => document.querySelector('[data-e2e="post_video_button"]') || byText("button", /^post$/i);
  const ready = await waitFor(() => (enabled(postButton()) ? postButton() : null), 15 * 60000, 1000);
  if (!ready) throw new Error("TikTok never finished taking the video, so the Post button stayed off.");
  await sleep(3000);

  const posted = () => location.pathname.includes("/tiktokstudio/content") || byText("div,span,h1,h2,p", /(video|post) (has been|was) (uploaded|published|posted)|manage (your )?posts|video published/i);
  if (job.auto) {
    show("Posting…");
    postButton().click();
    // TikTok sometimes asks once more (for example while its checks are still running).
    const again = await waitFor(() => byText("button", /^(post now|post anyway|continue to post)$/i), 8000);
    if (again) again.click();
    if (!(await waitFor(posted, 3 * 60000, 1000))) throw new Error("Post was pressed, but TikTok did not confirm it. Check your TikTok profile before retrying, so it does not go out twice.");
  } else {
    show("Ready. Check it over and press Post.", "wait");
    if (!(await waitFor(posted, 30 * 60000, 1500))) throw new Error("The post was filled in but Post was not pressed within 30 minutes.");
  }
  return { url: "" };
});
