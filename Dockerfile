# PRISM, as a container.
#
# The bot is a long-running process: it holds a Discord gateway connection and
# runs timers for giveaways, scheduled posts and feeds. It must not be deployed
# to anything that scales to zero, and it must not run more than once at a time
# or every event fires twice.
#
# State lives in /app/data by default. Mount a volume there, or set DATABASE_URL
# to a PostgreSQL instance, or the bot starts empty after every deploy.

FROM node:22-slim

ENV NODE_ENV=production \
    NODE_OPTIONS=--enable-source-maps

WORKDIR /app

# Dependencies first, so a source edit does not reinstall them.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Source, plus the marketing site so the bot can serve it on the same origin as
# the dashboard. docs/ is not needed at runtime.
COPY src ./src
COPY site ./site

# The process runs as a normal user. A moderation bot holding a token has no
# reason to be root.
RUN mkdir -p /app/data && chown -R node:node /app
USER node

# The dashboard binds here. Discord connects out, so no other port is opened.
ENV DASHBOARD_PORT=3000 \
    DASHBOARD_HOST=0.0.0.0

EXPOSE 3000

# The dashboard's own health endpoint, which reports the guild count as well as
# liveness. Using it means "healthy" is the same thing the keepalive checks.
HEALTHCHECK --interval=60s --timeout=10s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.DASHBOARD_PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
