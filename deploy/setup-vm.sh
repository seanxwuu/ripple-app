#!/usr/bin/env bash
# One-time setup of Ripple on a small Linux VM (written for Debian 12 on a
# Google Cloud e2-micro). Run from a checkout of the repo:
#
#   sudo bash deploy/setup-vm.sh
#
# It adds swap (the build needs more than 1 GB), installs Docker, writes the
# server's secrets to deploy/.env, starts Ripple with HTTPS, schedules a nightly
# backup, and checks GitHub every five minutes for a new version. Safe to run again: it keeps an
# existing .env and never regenerates secrets.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then echo "Run with sudo."; exit 1; fi
cd "$(dirname "$0")"
DEPLOY_DIR="$(pwd)"

echo "==> Swap"
if ! swapon --show | grep -q /swapfile; then
  if [ ! -f /swapfile ]; then fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null; fi
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "==> Docker"
if ! command -v docker >/dev/null; then
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl >/dev/null
  install -m 0755 -d /etc/apt/keyrings
  . /etc/os-release
  curl -fsSL "https://download.docker.com/linux/${ID}/gpg" -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${ID} ${VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin >/dev/null
fi

echo "==> Settings"
if [ ! -f .env ]; then
  # A custom domain can be passed as SITE_ADDRESS=hub.example.com. Otherwise
  # use a free sslip.io name that points at this machine's public address.
  if [ -z "${SITE_ADDRESS:-}" ]; then
    IP="$(curl -fsS -m 5 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip 2>/dev/null || curl -fsS -m 5 https://api.ipify.org)"
    SITE_ADDRESS="${IP//./-}.sslip.io"
  fi
  umask 077
  cat > .env <<ENV
SITE_ADDRESS=${SITE_ADDRESS}
HUB_AUTH=1
HUB_SECRET=$(openssl rand -hex 32)
HUB_SETUP_CODE=$(openssl rand -hex 8)
ENV
  echo "Wrote ${DEPLOY_DIR}/.env"
else
  echo "Keeping existing ${DEPLOY_DIR}/.env"
fi
SITE_ADDRESS="$(grep '^SITE_ADDRESS=' .env | cut -d= -f2)"
SETUP_CODE="$(grep '^HUB_SETUP_CODE=' .env | cut -d= -f2)"

echo "==> Start"
# The app is built on GitHub after every merge to main. Download that build if this
# machine can (see the README: Fast updates); otherwise build it here, which is slow.
export HUB_TAG="$(sudo -u "$(stat -c %U ..)" git -C .. rev-parse HEAD)"
if docker compose pull hub >/dev/null 2>&1; then
  docker compose up -d --no-build
else
  echo "No prebuilt app could be downloaded, so building it here (5 to 15 minutes on a small machine)."
  docker compose up -d --build
fi

echo "==> Nightly backup at 03:17, 14 kept"
cat > /etc/cron.d/hub-backup <<CRON

echo "==> Updates: checks GitHub every five minutes and updates when main has changed"
cat > /etc/cron.d/hub-update <<CRON
*/5 * * * * root bash ${DEPLOY_DIR}/auto-update.sh >> /var/log/hub-update.log 2>&1
CRON
17 3 * * * root bash ${DEPLOY_DIR}/backup.sh >> /var/log/hub-backup.log 2>&1
CRON

echo
echo "Done. Give the certificate a minute, then open:"
echo "  https://${SITE_ADDRESS}"
echo "Create the admin account with this setup code:"
echo "  ${SETUP_CODE}"
echo "Keep ${DEPLOY_DIR}/.env safe: HUB_SECRET in it encrypts every saved API key."
