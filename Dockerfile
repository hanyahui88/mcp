FROM node:22-alpine AS build
WORKDIR /app

COPY package.json ./
RUN npm install

COPY tsconfig.json ./
COPY src ./src
COPY skills ./skills
RUN npm run build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY --from=build /app/skills ./skills

RUN mkdir -p /app/data/uploads && chown -R node:node /app
USER node

EXPOSE 8081
CMD ["node", "dist/index.js"]
