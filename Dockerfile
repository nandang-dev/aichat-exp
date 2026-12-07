# ---- build: compile the NestJS app and the db:setup script ------------------
FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
# --ignore-scripts: no dependency lifecycle scripts run during the build.
RUN npm ci --ignore-scripts

COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build \
 && npx tsc scripts/db-setup.ts --outDir dist-scripts --module commonjs --target es2023 \
      --esModuleInterop --skipLibCheck --types node \
 && npm prune --omit=dev --ignore-scripts

# ---- runtime ------------------------------------------------------------------
FROM node:22-bookworm-slim
WORKDIR /app

# antiword: used by textract to read legacy .doc files. curl: Coolify's health check runs curl inside the container.
RUN apt-get update \
 && apt-get install -y --no-install-recommends antiword curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PORT=3000

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-scripts ./dist-scripts
COPY public ./public
COPY sql ./sql
# Demo tenant. Mount a volume on /app/docs to keep uploaded documents across deploys.
COPY docs ./docs

# docs/ receives uploads; data/ holds indexes when VECTOR_STORE=json.
RUN mkdir -p /app/data && chown -R node:node /app/docs /app/data
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/rag/test" > /dev/null || exit 1

CMD ["node", "dist/main.js"]
