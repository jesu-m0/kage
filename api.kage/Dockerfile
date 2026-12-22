# Debian slim (glibc) rather than alpine: better-sqlite3 ships prebuilt glibc binaries, so
# `npm install` needs no C toolchain. Streaming is pure JS, no ffmpeg.

FROM node:22-bookworm-slim

WORKDIR /app

# Manifest first for Docker layer caching.
COPY package*.json ./
RUN npm install --omit=dev

# Source (includes the static catalog.json and src/db/schema.sql).
COPY src/ ./src/

# Data dir for the SQLite file (favorites). Owned by the non-root user so the
# named volume inherits writable ownership on first creation.
RUN mkdir -p /data && chown -R node:node /data
ENV DATA_DIR=/data

EXPOSE 8080

USER node

CMD ["node", "src/server.js"]
