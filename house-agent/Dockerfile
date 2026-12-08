FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
ENV NODE_ENV=production HOUSE_AGENT_PORT=8650 HOUSE_AGENT_DATA=/data
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8650
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- --header="Authorization: Bearer $HOUSE_AGENT_TOKEN" http://127.0.0.1:8650/health >/dev/null || exit 1
CMD ["node", "src/server.js"]
