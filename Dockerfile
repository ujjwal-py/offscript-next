# syntax=docker/dockerfile:1

# Next.js standalone app and Prisma migrations.

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS base
# Needed by Next's native binaries and Prisma on Alpine.
RUN apk add --no-cache libc6-compat openssl
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# Dependencies
FROM base AS deps
# postinstall generates Prisma Client, so include its schema and config.
# Prisma config needs a URL during generation; this one is build-only.
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build?schema=public"
COPY package.json package-lock.json ./
COPY prisma.config.ts ./
COPY prisma ./prisma
# Keep install scripts enabled so Prisma gets the Alpine engine it needs.
RUN npm ci

# Development
FROM base AS dev
ENV NODE_ENV=development
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Compose mounts uploads here.
RUN mkdir -p uploads
EXPOSE 3000
# Regenerate in case the mounted Prisma schema changed.
CMD ["sh", "-c", "npx prisma generate && npm run dev"]

# Production build
FROM base AS builder
ENV NODE_ENV=production
# Prisma config needs a URL at build time; the runner gets its own at runtime.
ARG DATABASE_URL="postgresql://build:build@localhost:5432/build?schema=public"
ENV DATABASE_URL=${DATABASE_URL}
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Generate Prisma Client and build the app.
RUN npm run build

# Database migrations
FROM base AS migrator
ENV NODE_ENV=production
# Install Prisma here so the config can resolve prisma/config and dotenv/config.
# The migration image doesn't need the app's full node_modules.
COPY package.json package-lock.json /tmp/
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN PRISMA_VERSION="$(node -p "require('/tmp/package-lock.json').packages['node_modules/prisma'].version")" \
 && rm -f /tmp/package.json /tmp/package-lock.json \
 && npm init -y >/dev/null \
 && npm install --no-save --no-audit --no-fund --cache /tmp/npm-cache "prisma@${PRISMA_VERSION}" \
 && rm -rf /tmp/npm-cache
# Compose supplies DATABASE_URL when this container runs.
CMD ["npx", "prisma", "migrate", "deploy"]

# Production runtime
FROM base AS runner
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup --system --gid 1001 nodejs \
 && adduser --system --uid 1001 nextjs
# Standalone doesn't include public files or .next/static.
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# Keep uploads writable by the runtime user.
RUN mkdir -p uploads && chown 1001:1001 uploads
USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]
