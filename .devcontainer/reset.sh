#!/usr/bin/env bash
# Wipe the playground and start over with a fresh demo deal.
#   npm run playground:reset
set -euo pipefail
cd "$(dirname "$0")/.."
if ! grep -q "^PLAYGROUND=true" .env 2>/dev/null; then
  echo "This only runs in the test playground (PLAYGROUND=true in .env)." >&2; exit 1
fi
echo "==> Erasing the playground database and uploaded files"
psql "postgres://postgres:postgres@localhost:5432/postgres" -qc "drop database if exists doorstep with (force)"
find storage -mindepth 1 -not -name .gitkeep -delete 2>/dev/null || true
npm run --silent db:migrate
npm run --silent db:seed
bash .devcontainer/start.sh
