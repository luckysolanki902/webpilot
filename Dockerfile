FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base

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
RUN npm ci --omit=dev --ignore-scripts && ./node_modules/.bin/playwright install --with-deps chromium --only-shell && rm -rf /var/lib/apt/lists/* && npm cache clean --force
COPY --from=compile /app/dist dist
COPY deploy/isolated.mjs deploy/
RUN mkdir /run/webpilot && chown node:node /run/webpilot
USER node
CMD ["node","dist/service.js"]
