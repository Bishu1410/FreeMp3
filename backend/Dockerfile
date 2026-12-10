FROM node:22-bookworm-slim

# Install ffmpeg, python3 (for yt-dlp zipimport binary), and curl/certs
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    ffmpeg \
    python3 \
  && rm -rf /var/lib/apt/lists/*

# Install the latest official yt-dlp binary so YouTube extraction stays current
RUN curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp

WORKDIR /app

# Install backend dependencies (yt-dlp-bridge + archiver)
COPY backend/package.json ./backend/package.json
RUN cd /app/backend && npm install --omit=dev

# Copy shared parallel pipeline and backend server
COPY lib ./lib
COPY backend/server.mjs ./backend/server.mjs

ENV NODE_ENV=production
ENV PORT=8787
ENV DEFAULT_CONCURRENCY=2
ENV MAX_CONCURRENCY=4

EXPOSE 8787

WORKDIR /app/backend
CMD ["node", "server.mjs"]
