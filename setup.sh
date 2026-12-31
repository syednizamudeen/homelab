#!/usr/bin/env bash
# First-time setup on the laptop. Safe to run again: it keeps values already in .env.
set -euo pipefail
cd "$(dirname "$0")"
MEDIA_DIR="${MEDIA_DIR:-/srv/media}"

command -v docker >/dev/null || { echo "Docker is not installed. See README, step 1."; exit 1; }
docker compose version >/dev/null || { echo "The Docker Compose plugin is missing."; exit 1; }

[ -f .env ] || cp .env.example .env
chmod 600 .env

get() { sed -n "s/^$1=//p" .env; }
fill() { # fill KEY VALUE, only if KEY is blank
  if [ -z "$(get "$1")" ] && [ -n "$2" ]; then sed -i "s|^$1=.*|$1=$2|" .env; fi
}

fill LAN_IP "$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)"
fill RENDER_GID "$(getent group render | cut -d: -f3 || true)"
fill SMB_PASS "$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"

for key in LAN_IP RENDER_GID SMB_USER SMB_PASS; do
  [ -n "$(get "$key")" ] || { echo "Please set $key in .env, then run this again."; exit 1; }
done
[ -e /dev/dri/renderD128 ] || {
  echo "/dev/dri/renderD128 not found. Remove 'devices' and 'group_add' from jellyfin in compose.yaml,"
  echo "then start with: docker compose up -d"; exit 1; }

sudo mkdir -p "$MEDIA_DIR/movies" "$MEDIA_DIR/shows"
sudo chown 1000:1000 "$MEDIA_DIR" "$MEDIA_DIR/movies" "$MEDIA_DIR/shows"

docker compose config -q
echo "Ready. Laptop IP: $(get LAN_IP)"
echo "Shared folder login: user $(get SMB_USER), password is SMB_PASS in .env"
echo "Check .env, then run: docker compose up -d"
