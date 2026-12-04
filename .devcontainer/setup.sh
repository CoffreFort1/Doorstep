#!/usr/bin/env bash
# First start of the test playground (runs once per codespace).
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Installing packages"
npm ci --no-audit --no-fund

if [ ! -f .env ]; then
  echo "==> Creating playground settings (.env) with fresh random secrets"
  APP_PW="$(openssl rand -hex 16)"
  cat > .env <<EOF
# Test playground settings, created by .devcontainer/setup.sh.
# Never reuse these for staging or production.
DATABASE_URL_ADMIN=postgres://postgres:postgres@localhost:5432/doorstep
DATABASE_URL=postgres://doorstep_app:${APP_PW}@localhost:5432/doorstep
DB_APP_PASSWORD=${APP_PW}
APP_SECRET=$(openssl rand -hex 32)
APP_URL=http://localhost:3000
STORAGE_DRIVER=local
STORAGE_DIR=./storage
INLINE_JOBS=true
PLAYGROUND=true
REQUIRE_BROKER_MFA=false
REQUIRE_VIRUS_SCAN=false
AI_MONTHLY_QUESTION_LIMIT=200
SIGNUP_CODE=pilot-2026
DEV_INTERNAL_URL=http://localhost:3000
EOF
fi

echo "==> Waiting for the database"
for _ in $(seq 1 60); do pg_isready -h localhost -U postgres -q && break; sleep 1; done

echo "==> Setting up tables and permission rules"
npm run --silent db:migrate

DEALS=$(psql "postgres://postgres:postgres@localhost:5432/doorstep" -tAc "select count(*) from deals")
if [ "$DEALS" = "0" ]; then
  echo "==> Loading the demo deal"
  npm run --silent db:seed
fi

echo "==> Building the app (about a minute)"
npm run --silent build

echo "==> Playground ready"
