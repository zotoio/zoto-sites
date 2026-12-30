FROM node:26-alpine AS deps
WORKDIR /home/root
COPY package.json yarn.lock ./
# Node 26 Alpine no longer ships Yarn.
RUN npm install -g yarn@1.22.22 \
    && yarn install --frozen-lockfile --production

FROM node:26-alpine
# Runtime: no package managers (npm/npx/corepack/yarn); start with node directly.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v*
WORKDIR /home/root
COPY package.json yarn.lock index.js ./
COPY lib ./lib
COPY --from=deps /home/root/node_modules ./node_modules
ENV PORT=3001
EXPOSE 3001
ENTRYPOINT ["node", "--network-family-autoselection-attempt-timeout=2000", "index.js"]
