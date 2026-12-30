# REAP Store: runs on any host that can run a Docker container with a persistent disk.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data TRUST_PROXY=1
RUN mkdir -p /data /backups && chown node:node /data /backups
VOLUME /data
EXPOSE 8080
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
