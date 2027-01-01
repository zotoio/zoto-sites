FROM node:22-alpine
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v* || true
WORKDIR /app
COPY backends/auth/package.json backends/auth/index.mjs ./
COPY backends/auth/src ./src
COPY backends/auth/public ./public
COPY backends/auth/client ./client
COPY docs/screenshots/auth ./public/docs/screenshots
RUN mkdir -p /data && chown node:node /data
ENV AUTH_HOST=0.0.0.0
ENV AUTH_PORT=8790
ENV AUTH_DATA_DIR=/data
EXPOSE 8790
USER node
CMD ["node", "index.mjs"]
