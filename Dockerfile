FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --no-audit --no-fund

# Run the native Node service with matching PostgreSQL 17 backup and restore tools.
FROM postgres:17-bookworm AS drill
WORKDIR /app
COPY --from=dependencies /usr/local/bin/node /usr/local/bin/node
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY postgres ./postgres
COPY src/server ./src/server
COPY scripts/migrate-postgres.mjs scripts/recovery-drill.mjs ./scripts/
USER postgres
ENTRYPOINT ["node", "scripts/recovery-drill.mjs"]
