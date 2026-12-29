FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c
WORKDIR /opt/tap
COPY package.json package-lock.json LICENSE ./
COPY packages/manifest/package.json packages/manifest/
COPY packages/eval-runner/package.json packages/eval-runner/
COPY vendor/ink/ vendor/ink/
COPY scripts/sync-ink.mjs scripts/
RUN node scripts/sync-ink.mjs --check && npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY packages/manifest/src/ packages/manifest/src/
COPY apps/node-proxy/ apps/node-proxy/
RUN node apps/node-proxy/profile.ts > fixture.json
USER 1000:1000
ENTRYPOINT ["node", "apps/node-proxy/server.ts"]
