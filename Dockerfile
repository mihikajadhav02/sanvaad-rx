# Sanvaad Rx: one small Node image. Runs with no keys (browser speech, rules, browser voices).
# Also the Railway build: Railway builds this Dockerfile, injects PORT, and mounts a volume at /app/data.
FROM node:22-alpine
WORKDIR /app
# TZ: the clinic's "today" (queue, day summary, daily caps) is India time, not UTC.
# Daily caps are ON by default for a public deployment; set a variable to 0 to remove that cap.
# docker-compose uses the same defaults.
ENV NODE_ENV=production PORT=3000 DATA_DIR=/app/data TZ=Asia/Kolkata \
    DAILY_STT_LIMIT=500 DAILY_TTS_LIMIT=300 DAILY_LLM_LIMIT=1000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY public ./public
COPY demo-data ./demo-data
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 3000
# Uses $PORT so it also works where the platform sets the port.
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null || exit 1
CMD ["node", "server/index.js"]
