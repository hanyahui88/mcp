# 构建阶段：Node.js 24 是运行时，Bun 仅负责依赖安装和脚本执行。
FROM node:24-alpine AS build
ARG BUN_VERSION=1.4.5
RUN apk add --no-cache bash curl unzip
ENV BUN_INSTALL=/root/.bun
RUN curl -fsSL https://bun.com/install | bash -s "bun-v${BUN_VERSION}" \
    && test "$(bun --version)" = "${BUN_VERSION}"
ENV PATH="${BUN_INSTALL}/bin:${PATH}"

WORKDIR /app

COPY package.json bun.lock .bun-version ./
RUN test "$(cat .bun-version)" = "${BUN_VERSION}" \
    && bun install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src
COPY skills ./skills
RUN bun run build

# 运行阶段仍使用 Node.js 24；复用构建阶段固定版本的 Bun 安装生产依赖。
FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build /root/.bun/bin/bun /usr/local/bin/bun
COPY package.json bun.lock .bun-version ./
RUN test "$(bun --version)" = "$(cat .bun-version)" \
    && bun install --production --frozen-lockfile

COPY --from=build /app/dist ./dist
COPY --from=build /app/skills ./skills

RUN mkdir -p /app/data/uploads && chown -R node:node /app
USER node

EXPOSE 8081
CMD ["node", "dist/index.js"]
