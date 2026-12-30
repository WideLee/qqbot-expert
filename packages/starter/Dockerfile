# CloudBase CloudRun production image for QQBot Starter
# Note: Only packages/ and modules/ are copied. Any third-party plugin under local/plugins/
# must be ejected into modules/ (`npm run plugin:eject <id>`) before deploying.
# The entire local/ directory (secrets.json, qqbot.db, local/plugins/) is strictly excluded.
FROM node:22-slim AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages ./packages
COPY modules ./modules
RUN npm install
RUN npm run build

FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
ENV BOT_TRANSPORT=webhook
ENV PUBLIC_ADMIN_UI=false

RUN apt-get update && apt-get install -y --no-install-recommends fonts-noto-cjk && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app /app
EXPOSE 8080
CMD ["node", "packages/starter/dist/server/main.js"]
