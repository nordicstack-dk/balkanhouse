# Self-hosting template (the shop itself deploys to Vercel; this file is not
# used there). Requirements before it builds:
# - next.config.ts must set `output: 'standalone'` (not set today);
# - secrets (DATABASE_URL, PAYLOAD_SECRET, ...) are passed at `docker run`
#   time, never baked into the image: .dockerignore keeps .env* out of the
#   build context (audit SUPPLY-12).
# Payload 3.97 needs Node ^22.23.5 || ^24.22.3; node:24-alpine tracks the
# current 24.x. Pin an exact >= 24.22.3 tag (or a digest) for reproducible builds.

FROM node:24-alpine AS base
RUN apk add --no-cache libc6-compat \
  && corepack enable \
  && corepack prepare pnpm@10.12.1 --activate

# Dependencies
FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# xlsx is a file: dependency on the vendored SheetJS tarball.
COPY vendor ./vendor
RUN pnpm install --frozen-lockfile

# Build
FROM base AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm run build

# Runtime: non-root user, standalone output only
FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 --ingroup nodejs nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]
