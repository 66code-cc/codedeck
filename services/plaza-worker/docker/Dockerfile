FROM node:24-alpine

WORKDIR /app
COPY worker.mjs ./worker.mjs
COPY server.mjs ./server.mjs
COPY migrations ./migrations

RUN mkdir -p /data/bundles && chown -R node:node /app /data

USER node
ENV NODE_ENV=production \
    PORT=8095 \
    DATA_DIR=/data \
    MIGRATIONS_DIR=/app/migrations \
    AUTH_API_BASE=http://sub2api:8080

EXPOSE 8095
HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=10s \
  CMD wget -q -T 3 -O /dev/null http://127.0.0.1:8095/health || exit 1

CMD ["node", "/app/server.mjs"]
