# 构建阶段：Node.js 24 是运行时，Bun 仅负责依赖安装和脚本执行。
FROM node:24-alpine AS build
RUN apk add --no-cache bash curl
ENV BUN_INSTALL=/root/.bun
RUN curl -fsSL https://bun.sh/install | bash
ENV PATH="${BUN_INSTALL}/bin:${PATH}"

WORKDIR /app

COPY package.json bun.lock .bun-version ./
RUN bun install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src
COPY skills ./skills
RUN bun run build

# 运行阶段仍使用 Node.js 24；只安装生产依赖并复用构建阶段的 Bun 二进制。
FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build /root/.bun/bin/bun /usr/local/bin/bun
COPY package.json bun.lock .bun-version ./
RUN bun install --production --frozen-lockfile

COPY --from=build /app/dist ./dist
COPY --from=build /app/skills ./skills

RUN mkdir -p /app/data/uploads && chown -R node:node /app
USER node

EXPOSE 8081
CMD ["node", "dist/index.js"]
