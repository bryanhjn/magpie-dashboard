FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production \
    HOME=/tmp \
    WATCH_ADDR=0.0.0.0:3480 \
    MAGPIE_URL=http://127.0.0.1:3425

COPY package.json ./
COPY src ./src

USER node
EXPOSE 3480

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "src/healthcheck.js"]

CMD ["node", "src/index.js"]