# One image for both Fly.io process groups:
#   web    - the Next.js app (scripts/start-web.sh)
#   worker - virus scanning, PDF/Word/Excel reading, OCR, emails (scripts/start-worker.sh)

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
COPY . .
RUN NEXT_TELEMETRY_DISABLED=1 npm run build && npm prune --omit=dev

# Runtime: Ubuntu 24.04 LTS (current ClamAV, Tesseract and Poppler), with
# Node.js copied from the official image used to build the app.
FROM ubuntu:24.04
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
COPY --from=deps /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates poppler-utils tesseract-ocr tesseract-ocr-eng \
      clamav clamav-daemon clamdscan \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /var/run/clamav /var/lib/clamav \
 && chown clamav:clamav /var/run/clamav /var/lib/clamav \
 && useradd --system --create-home --shell /usr/sbin/nologin app
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 NPM_CONFIG_UPDATE_NOTIFIER=false
COPY --from=build /app/package.json /app/package-lock.json /app/next.config.mjs /app/tsconfig.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/lib ./lib
COPY --from=build /app/worker ./worker
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/db ./db
COPY --from=build /app/tests/fixtures.ts ./tests/fixtures.ts
RUN chown -R app:app /app/.next
EXPOSE 3000
CMD ["sh", "scripts/start-web.sh"]
