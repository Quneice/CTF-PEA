#!/usr/bin/env bash
# One-click reset for the enterprise-chain lab.
# Recreates every container/network and wipes the Redis AOF volume, then
# re-seeds the flag and runs the five-step verification.
set -euo pipefail
cd "$(dirname "$0")"
if [ -f .env ]; then set -a; . ./.env; set +a; fi

echo "[reset] removing lab containers, networks and volumes..."
docker compose down --remove-orphans --volumes

if ! docker image inspect ctf-lab-enterprise-dmz-jump:latest >/dev/null 2>&1; then
  echo "[reset] jump image missing, building it once..."
  docker compose build dmz-jump
fi

echo "[reset] starting a fresh lab..."
docker compose up -d --no-build

echo "[reset] verifying the attack path..."
./verify.sh
echo "[reset] lab restored to its initial state."
