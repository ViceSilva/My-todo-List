# Built from the repo root (see deploy/docker-compose.yml). Node runs the TypeScript directly.
FROM node:26-slim
WORKDIR /app
RUN npm install -g pnpm@10.34.9
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile --prod --filter @todo/server...
COPY packages/core packages/core
COPY apps/server apps/server
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "apps/server/src/index.ts"]
