FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS base

FROM base AS compile
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY scripts/build.mjs scripts/
COPY src src
RUN npm run build

FROM base
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
# The service only needs Node, its locked runtime dependencies and Chromium.
RUN npm ci --omit=dev --ignore-scripts \
    && ./node_modules/.bin/playwright install --with-deps chromium --only-shell \
    && npm cache clean --force \
    && rm -rf /var/lib/apt/lists/* /root/.npm /usr/local/lib/node_modules/npm \
        /usr/local/lib/node_modules/corepack /opt/yarn-* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
        /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --from=compile /app/dist dist
COPY deploy/isolated.mjs deploy/
RUN mkdir /run/webpilot && chown node:node /run/webpilot
USER node
CMD ["node","dist/service.js"]
