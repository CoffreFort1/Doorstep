#!/usr/bin/env bash
# Every start of the test playground: point links at this codespace's public
# address, apply any new database changes, and launch the app on port 3000.
# App log: /tmp/doorstep.log
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "${CODESPACE_NAME:-}" ] && [ -n "${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}" ]; then
  URL="https://${CODESPACE_NAME}-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
else
  URL="http://localhost:3000"
fi
sed -i "s#^APP_URL=.*#APP_URL=${URL}#" .env

for _ in $(seq 1 60); do pg_isready -h localhost -U postgres -q && break; sleep 1; done
npm run --silent db:migrate >/dev/null
# Adds anything new to the demo data (e.g. the staff account) without touching what's there.
grep -q '^PLAYGROUND=true' .env && npm run --silent db:seed >/dev/null || true
[ -d .next ] || npm run --silent build

pkill -f "next-server" 2>/dev/null || true
pkill -f "next start" 2>/dev/null || true
setsid nohup npm start -- -p 3000 > /tmp/doorstep.log 2>&1 < /dev/null &

for _ in $(seq 1 60); do curl -sf http://localhost:3000/api/health >/dev/null && break; sleep 1; done
echo "Doorstep is running at ${URL}"
