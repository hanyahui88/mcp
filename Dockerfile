FROM node:24-alpine AS build
ARG BUN_VERSION=1.4.5
RUN apk add --no-cache bash curl unzip
ENV BUN_INSTALL=/root/.bun
ENV PATH="${BUN_INSTALL}/bin:${PATH}"
RUN curl -fsSL https://bun.com/install | bash -s "bun-v${BUN_VERSION}" && test "$(bun --version)" = "${BUN_VERSION}"
WORKDIR /app
COPY package.json bun.lock .bun-version ./
COPY apps/mcp-server/package.json ./apps/mcp-server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/config/package.json ./packages/config/package.json
COPY packages/observability/package.json ./packages/observability/package.json
COPY packages/database/package.json ./packages/database/package.json
COPY packages/queue/package.json ./packages/queue/package.json
COPY packages/storage/package.json ./packages/storage/package.json
COPY workers/package.json ./workers/package.json
RUN test "$(cat .bun-version)" = "${BUN_VERSION}" && bun install --frozen-lockfile
COPY tsconfig.json ./tsconfig.json
COPY apps/mcp-server/tsconfig.json ./apps/mcp-server/tsconfig.json
COPY packages/config/tsconfig.json ./packages/config/tsconfig.json
COPY packages/config/src ./packages/config/src
COPY packages/contracts/tsconfig.json ./packages/contracts/tsconfig.json
COPY packages/contracts/src ./packages/contracts/src
COPY packages/observability/tsconfig.json ./packages/observability/tsconfig.json
COPY packages/observability/src ./packages/observability/src
COPY apps/mcp-server/src ./apps/mcp-server/src
COPY skills ./skills
RUN bun run build:mcp-server

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /root/.bun/bin/bun /usr/local/bin/bun
COPY package.json bun.lock .bun-version ./
COPY apps/mcp-server/package.json ./apps/mcp-server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/config/package.json ./packages/config/package.json
COPY packages/observability/package.json ./packages/observability/package.json
COPY packages/database/package.json ./packages/database/package.json
COPY packages/queue/package.json ./packages/queue/package.json
COPY packages/storage/package.json ./packages/storage/package.json
COPY workers/package.json ./workers/package.json
RUN test "$(bun --version)" = "$(cat .bun-version)" && bun install --production --filter @mcp/mcp-server --frozen-lockfile
COPY --from=build /app/apps/mcp-server/dist ./apps/mcp-server/dist
COPY --from=build /app/packages/config/dist ./packages/config/dist
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/observability/dist ./packages/observability/dist
COPY --from=build /app/skills ./skills
RUN mkdir -p /app/data/uploads /app/data/credentials && chown -R node:node /app
USER node
EXPOSE 8081
CMD ["node","apps/mcp-server/dist/index.js"]
