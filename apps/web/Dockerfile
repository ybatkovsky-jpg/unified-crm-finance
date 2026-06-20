# Multi-stage Dockerfile for Next.js 16 app
# Supports both development (with HMR via volume mounts) and production (standalone output)

FROM node:22-alpine AS base
# Install dependencies only when needed
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Dependencies stage - shared by dev and prod
FROM base AS deps
COPY package.json package-lock.json* ./
RUN npm ci

# Builder stage - for production builds
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# Production stage - minimal runtime image
FROM base AS prod
ENV NODE_ENV=production
# Copy standalone output from Next.js build (includes apps/web structure)
COPY --from=builder --chown=node:node /app/.next/standalone/apps/web ./apps/web
COPY --from=builder --chown=node:node /app/.next/standalone/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/.next/static ./apps/web/.next/static
# Copy public assets
COPY --from=builder /app/public ./apps/web/public

USER node
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

WORKDIR /app/apps/web
CMD ["node", "server.js"]

# Development stage - for local development with hot reload
FROM base AS dev
COPY --from=deps /app/node_modules ./node_modules
COPY . .
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# This target is meant to be used with volume mounts for HMR
CMD ["npm", "run", "dev"]
