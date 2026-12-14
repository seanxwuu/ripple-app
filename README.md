# Ripple

> A public snapshot of Ripple for viewing. Development happens in a private repo, so this copy is updated by hand.

A hub for making short videos with the AI tools you already pay for and posting them to every platform at once.

- **Studio**: make video, pictures, music and voice-overs with Higgsfield, Runway, Google Veo, OpenAI Sora, Synthesia, ElevenLabs, Stability, or any other tool through an endpoint of your own. Trim a clip, reframe it to 9:16 and lay music under it.
- **Posts**: one video, a caption per platform, sent at the same moment to TikTok, Instagram Reels, YouTube Shorts, Facebook and X. Send now, at the best time, or keep a draft to approve. A preview shows each platform's version, and a calendar shows what is lined up.
- **Crest**: the assistant. Ask for a video and it writes the shot, makes it, scores it with music, writes the captions and hashtags, picks the time and leaves the post ready. It asks before anything is posted, scheduled or deleted.
- **Insights**: reads each post's numbers back from the platforms, scores it against the usual post on the same platform, shows the best and worst, works out the best times to post, and writes lessons that the next captions are drafted from.
- **Replies**: reads comments, drafts an answer in the brand's voice, and either waits for you, queues it for sending hours, or sends on its own. Complaints are never answered automatically.
- **Profiles**: the brand, and for each platform its handle, voice and standing hashtags.
- **Connections**, **Settings**, **Admin**: keys, preferences, people, backups and health.

Nothing is posted on a guess: a post goes out only when a person presses the button, approves a draft, or agrees to Crest's request. Auto-reply is off until an owner switches it on per platform.

## Run it on your computer

```bash
npm install
npm run dev
```

Open http://localhost:3100. Everything is connected from the Connections screen. ffmpeg must be installed for editing (`brew install ffmpeg` or `apt install ffmpeg`).

Checks: `npm run typecheck`, `npm run build`, then `npm run smoke` (sign-in, workspace isolation, roles, URL guard, sessions).

## Put it on a server

Written for a small Debian or Ubuntu VM with ports 80 and 443 open. Video work wants at least 2 GB of memory.

1. **Get the code onto the VM.** If you deploy from a private fork, give the VM a read-only deploy key:
   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N ""
   cat ~/.ssh/id_ed25519.pub
   ```
   Add that line under the repo's Settings → Deploy keys on GitHub, then:
   ```bash
   git clone git@github.com:seanxwuu/Ripple.git ~/Ripple
   ```
2. **Let the VM download the built app** (optional but much faster than building on the VM). On GitHub create a classic token with only `read:packages`, then on the VM:
   ```bash
   sudo docker login ghcr.io -u seanxwuu
   ```
   and paste the token as the password. (Docker is installed by the next step; if it is not there yet, run step 3 first and this afterwards.)
3. **Set it up.** With your own domain pointed at the VM:
   ```bash
   SITE_ADDRESS=ripple.example.com sudo -E bash ~/Ripple/deploy/setup-vm.sh
   ```
   Without `SITE_ADDRESS` it uses a free `sslip.io` name for the VM's address. The script installs Docker, writes `deploy/.env` with fresh secrets, starts Ripple behind HTTPS, schedules a nightly backup, and schedules the update check.
4. **Open the address it prints** and create the admin account with the setup code it prints.

### Updates

Every merge to `main` is built on GitHub (`.github/workflows/image.yml`) into `ghcr.io/seanxwuu/ripple`. The VM checks GitHub every five minutes (`deploy/auto-update.sh`) and, when `main` has moved, backs up, downloads the new build and restarts. So: **merge to main, wait a few minutes, the site is updated.** To update at once:

```bash
sudo bash ~/Ripple/deploy/update.sh
```

The update log is `/var/log/hub-update.log`. `deploy/.env` holds `HUB_SECRET`, which encrypts every saved key: keep a copy somewhere safe. Restore a backup with `sudo bash ~/Ripple/deploy/restore.sh`.

## Connect things

All under **Connections**; each card has its own set-up steps and a Test button.

| What | Needs |
| --- | --- |
| Brain | An API key from Anthropic, OpenAI or Google, or any OpenAI-compatible endpoint. |
| YouTube | A Google Cloud OAuth client (Web application) with the YouTube Data API v3 on, and the redirect address the card shows. Then **Sign in with Google**. |
| TikTok | A TikTok developer app with Login Kit and the Content Posting API (Direct Post), and the redirect address the card shows. Then **Sign in with TikTok**. |
| Instagram and Facebook | A long-lived Page access token, the Page ID and the Instagram account ID. |
| X | The four keys of an app with Read and Write permission. |
| Video, pictures, music, voice | The tool's API key. |

Things the platforms decide, not Ripple:

- TikTok keeps every post from an unaudited app private, and gives apps no way to read or answer comments.
- Google keeps uploads from an unverified project private, and a project in testing signs you out every week.
- Instagram and Facebook fetch the video from this site, so it must be on a public https address.
- Reading replies on X needs an API plan that includes search, and reaches back seven days.
- Generating video, music and voice spends credits on your own account with each tool.

## How it is built

Next.js (app router) with one API route (`app/api/[...path]/route.ts`), a SQLite document store in `HUB_DATA_DIR`, and files for the library beside it. The parts:

| File | Does |
| --- | --- |
| `lib/mediagen.ts` | The video, picture, music and voice generators. |
| `lib/edit.ts` | ffmpeg: add music, trim, reframe. |
| `lib/social.ts` | Each platform: sign-in, publish, numbers, comments, replies. |
| `lib/posts.ts` | Drafts, the schedule, sending to every platform at once, captions. |
| `lib/insights.ts` | Scores, best times, lessons. |
| `lib/replies.ts` | Comments in, answers out. |
| `lib/pipeline.ts` | Idea → video → music → captions → post. |
| `lib/chat.ts` | Crest and its tools. |
| `lib/connections.ts` | The catalogue of connectors; keys are encrypted with `HUB_SECRET`. |

Keys never go in the repo: they are saved from the Connections screen, or set in `deploy/.env` on the server.
