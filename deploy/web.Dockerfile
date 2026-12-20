# The web app. Build from the repository root. The NEXT_PUBLIC_ values are built
# into the pages, so every environment needs an image of its own:
#   docker build -f deploy/web.Dockerfile --build-arg NEXT_PUBLIC_API_URL=https://api.example.com -t terrastra-web .

FROM docker.io/library/node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
# No dependency gets to run install scripts.
RUN npm ci --ignore-scripts --no-audit --no-fund --include-workspace-root -w @terrastra/web -w @terrastra/shared
COPY packages/shared packages/shared
COPY apps/web apps/web
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ARG NEXT_PUBLIC_TEZOS_NETWORK=shadownet
ARG NEXT_PUBLIC_TEZOS_RPC=
ARG NEXT_PUBLIC_SENTRY_DSN=
ARG NEXT_PUBLIC_SENTRY_ENVIRONMENT=
ARG NEXT_PUBLIC_RELEASE=
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_STANDALONE=1
RUN npm run build -w @terrastra/web

FROM docker.io/library/node:24-bookworm-slim
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static apps/web/.next/static
COPY --from=build /app/apps/web/public apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
