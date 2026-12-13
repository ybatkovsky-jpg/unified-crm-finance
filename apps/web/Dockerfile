# Собирается из корня репозитория: docker build -f apps/web/Dockerfile .
FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

FROM base AS build
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci
COPY apps/web/ ./
RUN ./node_modules/.bin/prisma generate
# При сборке Next.js загружает серверные модули. Рабочий ключ задаётся при запуске.
RUN AUTH_SECRET="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")" \
    ./node_modules/.bin/next build --webpack

FROM base AS runtime
ENV NODE_ENV=production
ENV PORT=3000
COPY --from=build --chown=node:node /app/ ./
RUN install -d -o node -g node /app/.local-uploads
USER node
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0"]
