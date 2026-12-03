#!/bin/sh
# Web process: runs the app as the unprivileged "app" user.
set -e
exec setpriv --reuid=app --regid=app --init-groups npm start
