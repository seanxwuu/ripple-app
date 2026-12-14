// YouTube Studio's upload dialog: pick the file, title and description, visibility, publish.
Ripple.start(async (job) => {
  const { sleep, waitFor, byText, enabled, visible, getFile, giveFile, typeInto, show, claim } = Ripple;

  const picker = () => document.querySelector('ytcp-uploads-file-picker input[type="file"], ytcp-uploads-dialog input[type="file"], input[type="file"][name="Filedata"]');
  let input = await waitFor(picker, 25000);
  if (!input) {
    // The dialog did not open by itself: use Create → Upload videos.
    const create = document.querySelector("#create-icon, ytcp-button#create-icon, [aria-label='Create']");
    if (create) { create.click(); await sleep(800); }
    const item = byText("tp-yt-paper-item, [role='menuitem']", /upload video/i);
    if (item) item.click();
    input = await waitFor(picker, 20000);
  }
  if (!input) throw new Error("YouTube Studio's upload box was not found. Check this browser is signed in to the right channel.");
  if (!(await claim())) return null;

  show("Fetching the video from Ripple…");
  const file = await getFile(job, (pct) => show(`Fetching the video from Ripple… ${pct}%`));
  giveFile(input, file);
  show("Uploading to YouTube…");

  const title = await waitFor(() => { const el = document.querySelector("#title-textarea #textbox"); return visible(el) ? el : null; }, 120000);
  if (!title) throw new Error("YouTube did not open the details step after the file was chosen. It may have refused the video, or hit the daily upload limit.");
  await sleep(1500);
  await typeInto(title, job.title.slice(0, 100));
  const description = document.querySelector("#description-textarea #textbox");
  if (description) await typeInto(description, job.text);

  const notForKids = await waitFor(() => document.querySelector('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]'), 10000);
  if (notForKids) { notForKids.scrollIntoView({ block: "center" }); notForKids.click(); }

  const visibility = { public: "PUBLIC", unlisted: "UNLISTED", private: "PRIVATE" }[job.privacy] || "PUBLIC";
  const choice = () => { const el = document.querySelector(`tp-yt-paper-radio-button[name="${visibility}"]`); return visible(el) ? el : null; };
  for (let step = 0; step < 5 && !choice(); step++) {
    const next = document.querySelector("#next-button");
    if (!next) break;
    next.click();
    await sleep(1500);
  }
  const pick = await waitFor(choice, 15000);
  if (!pick) throw new Error("YouTube's visibility step did not appear. A required question on an earlier step may need answering by hand.");
  pick.click();
  await sleep(800);

  const link = document.querySelector("a.ytcp-video-info, .video-url-fadeable a");
  const url = link ? link.href || link.textContent.trim() : "";
  const videoId = (/(?:youtu\.be\/|shorts\/|[?&]v=|\/video\/)([\w-]{11})/.exec(url) || [])[1] || "";

  const doneButton = () => document.querySelector("#done-button");
  const ready = await waitFor(() => (enabled(doneButton()) ? doneButton() : null), 15 * 60000, 1000);
  if (!ready) throw new Error("YouTube never finished taking the video, so Publish stayed off.");
  await sleep(1500);

  const published = () => document.querySelector("ytcp-video-share-dialog, ytcp-prechecks-warning-dialog") || !visible(document.querySelector("ytcp-uploads-dialog #done-button, #done-button"));
  if (job.auto) {
    show("Publishing…");
    doneButton().click();
    if (!(await waitFor(published, 5 * 60000, 1000))) throw new Error("Publish was pressed, but YouTube did not confirm it. Check YouTube Studio before retrying, so it does not go out twice.");
  } else {
    show("Ready. Check it over and press Publish.", "wait");
    if (!(await waitFor(published, 30 * 60000, 1500))) throw new Error("The video was filled in but Publish was not pressed within 30 minutes.");
  }
  return { url: videoId ? `https://youtu.be/${videoId}` : url, videoId };
});
