FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS base

FROM base AS compile
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY scripts/build.mjs scripts/
COPY src src
RUN npm run build

FROM base AS assets
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
    && ./node_modules/.bin/playwright install chromium --only-shell

# Install only libraries and fonts for the headless shell. Keep the distribution's
# package database intact so operators can audit the complete runtime.
FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers NODE_ENV=production
# Chrome for Testing x64 links ATK Bridge. The arm64 shell does not.
RUN extra='' \
    && if [ "$(dpkg --print-architecture)" = amd64 ]; then extra=libatk-bridge2.0-0t64; fi \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ca-certificates $extra libstdc++6 libatomic1 libasound2t64 libatk1.0-0t64 libatspi2.0-0t64 \
        libdbus-1-3 libdrm2 libgbm1 libglib2.0-0t64 libnspr4 libnss3 libudev1 \
        libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
        fontconfig fonts-noto-color-emoji fonts-unifont fonts-liberation fonts-ipafont-gothic \
        fonts-wqy-zenhei fonts-tlwg-loma-otf fonts-freefont-ttf \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir /run/webpilot && chown 1000:1000 /run/webpilot
# Ubuntu ships a standalone Pebble supervisor outside the package manager.
# Compose already supplies init. Do not ship an unused second process manager.
RUN rm -f /usr/bin/pebble
WORKDIR /app
COPY --from=base /usr/local/bin/node /usr/local/bin/node
COPY --from=assets /opt/browsers /opt/browsers
COPY --from=assets /app/package.json /app/package-lock.json ./
COPY --from=assets /app/node_modules node_modules
COPY --from=compile /app/dist dist
COPY deploy/isolated.mjs deploy/
USER 1000:1000
# Fail the image build with the missing library name, before launching Chrome.
RUN set -e; shell="$(find /opt/browsers -name chrome-headless-shell -type f -print -quit)"; \
    test -x "$shell"; libs="$(ldd "$shell")"; printf '%s\n' "$libs"; \
    if printf '%s\n' "$libs" | grep -q 'not found'; then exit 1; fi
CMD ["node","dist/service.js"]
