FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src/server ./src/server
COPY postgres ./postgres
COPY scripts/migrate-postgres.mjs ./scripts/
COPY worker.mjs ./
USER node
ENTRYPOINT ["node", "worker.mjs"]
