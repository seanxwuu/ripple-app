#!/usr/bin/env bash
# Pull the latest code from GitHub and restart Ripple. Data is kept.
#   sudo bash deploy/update.sh
#
# The app is built on GitHub after every merge (.github/workflows/image.yml).
# This script downloads that build, which takes about a minute. If it can't
# (the server isn't signed in to ghcr.io, or the build failed), it falls back
# to building here, which works but is slow on a small machine.
set -euo pipefail
cd "$(dirname "$0")"
# Two updates at once trip over each other while swapping the app, so a second one waits its turn out.
exec 9>/tmp/ripple-update.lock
if ! flock -n 9; then
  echo "Another update is already running (it may be waiting for the build on GitHub). Let it finish; nothing else is needed."
  exit 0
fi
bash ./backup.sh || echo "Backup failed; continuing with the update."
# The checkout belongs to the login user, so pull as them (their deploy key).
OWNER="$(stat -c %U ..)"
sudo -u "$OWNER" git -C .. pull --ff-only
export HUB_TAG="$(sudo -u "$OWNER" git -C .. rev-parse HEAD)"

# Give the app the memory this machine has, less room for the system: after moving to a bigger
# machine, running this script is all it takes for the app to use it.
TOTAL_MB="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
RESERVE_MB=$(( TOTAL_MB / 5 ))
if [ "$RESERVE_MB" -lt 280 ]; then RESERVE_MB=280; fi
if [ "$RESERVE_MB" -gt 2048 ]; then RESERVE_MB=2048; fi
APP_MB=$(( TOTAL_MB - RESERVE_MB ))
export HUB_MEM_LIMIT="${APP_MB}m"
export HUB_NODE_HEAP=$(( APP_MB * 7 / 10 ))
echo "This machine has ${TOTAL_MB} MB of memory; the app may use ${APP_MB} MB."

# A build left running on this machine by an earlier update keeps eating its memory for hours and
# slows everything down. Stop it before doing anything else.
if pgrep -f '^next-build' >/dev/null 2>&1; then
  echo "Stopping a build left over from an earlier update."
  pkill -9 -f '^next-build' || true
  sleep 2
fi
# Old app versions pile up (about a gigabyte each); a full disk makes the download fail.
docker image prune -af >/dev/null 2>&1 || true
docker builder prune -af >/dev/null 2>&1 || true

downloaded=""
why=""
for attempt in 1 2 3 4 5 6 7 8; do
  if why="$(docker compose pull hub 2>&1)"; then downloaded=1; break; fi
  # Not signed in to the registry: waiting won't help.
  if ! grep -q '"ghcr.io"' /root/.docker/config.json 2>/dev/null; then break; fi
  # Only a build that is not there yet is worth waiting for. Anything else (no disk space, no network) is shown.
  if ! printf '%s' "$why" | grep -qiE 'manifest unknown|not found'; then break; fi
  echo "The build for this version isn't ready on GitHub yet. Checking again in a minute ($attempt of 8)."
  sleep 60
done

if [ -n "$downloaded" ]; then
  docker compose up -d --no-build
elif [ "${1:-}" = "--build" ] || [ "$TOTAL_MB" -ge 3000 ]; then
  echo "Couldn't download the prebuilt app, so building it here. This is slow; see the README (Fast updates) to fix it."
  docker compose up -d --build
else
  # Building the app needs far more memory than a small machine has: it would run for hours and
  # make the site crawl. So nothing is changed and the version that is running keeps running.
  echo "The new version could not be downloaded, so nothing was changed. The current version is still running."
  echo "What the download said: $(printf '%s' "$why" | tail -n 2 | tr '\n' ' ')"
  echo "Try again in a few minutes. To build on this machine anyway (slow, and the site will lag while it runs): sudo bash deploy/update.sh --build"
  exit 1
fi
# Old app versions pile up (about a gigabyte each) and a full disk breaks updates.
docker image prune -af >/dev/null
docker builder prune -af >/dev/null 2>&1 || true
echo "Updated."
