# The API and, with another command, the worker. Build from the repository root:
#   docker build -f deploy/api.Dockerfile -t terrastra-api .

FROM docker.io/library/node:24-bookworm-slim AS packages
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
# No dependency gets to run install scripts.
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund -w @terrastra/api -w @terrastra/shared

FROM docker.io/library/node:24-bookworm-slim
ARG RELEASE=
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4000 RELEASE=$RELEASE
WORKDIR /app
COPY --from=packages /app ./
COPY packages/shared packages/shared
COPY apps/api apps/api
WORKDIR /app/apps/api
# Uploads are kept here unless an S3 bucket is set.
RUN mkdir .data && chown node:node .data
USER node
EXPOSE 4000
CMD ["node", "--import", "tsx", "src/server.ts"]
