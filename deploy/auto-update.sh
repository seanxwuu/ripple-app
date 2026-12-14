#!/usr/bin/env bash
# Checks GitHub for a newer version of the main branch and, when there is one,
# runs update.sh. setup-vm.sh schedules it every five minutes, so merging to
# main is all it takes to update the site. Nothing happens when nothing changed.
set -euo pipefail
cd "$(dirname "$0")"
OWNER="$(stat -c %U ..)"
BRANCH="$(sudo -u "$OWNER" git -C .. rev-parse --abbrev-ref HEAD)"
sudo -u "$OWNER" git -C .. fetch --quiet origin "$BRANCH"
if [ "$(sudo -u "$OWNER" git -C .. rev-parse HEAD)" = "$(sudo -u "$OWNER" git -C .. rev-parse FETCH_HEAD)" ]; then exit 0; fi
echo "$(date -Is) A new version is on GitHub. Updating."
bash ./update.sh
