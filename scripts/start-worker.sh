#!/bin/sh
# Worker process: starts the ClamAV virus scanner, then the job worker
# as the unprivileged "app" user.
#
# ClamAV needs its virus database (~300 MB, downloaded on first start) and
# about 1.5 GB of memory. If it cannot start, uploads stay hidden while
# REQUIRE_VIRUS_SCAN=true (the production default), which is the safe outcome.
set -e

if [ "${ENABLE_CLAMAV:-true}" = "true" ]; then
  echo "[start-worker] updating virus database"
  freshclam --stdout --quiet || echo "[start-worker] freshclam failed; using any database already present"
  if ls /var/lib/clamav/*.c?d >/dev/null 2>&1; then
    echo "[start-worker] starting clamd"
    clamd
    freshclam --daemon --checks=12 --quiet || true
  else
    echo "[start-worker] WARNING: no virus database; scanning is unavailable"
  fi
fi

exec setpriv --reuid=app --regid=app --init-groups npm run worker
