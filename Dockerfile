FROM node:26-alpine AS nginx-config
WORKDIR /build
COPY scripts/generate-nginx.js scripts/
COPY scripts/lib/ scripts/lib/
COPY sites/ sites/
COPY projects/botz.ai/ projects/botz.ai/
RUN node scripts/generate-nginx.js

# Official nginx replaces krewh/hardened-nginx, which was removed from Docker Hub.
# Pin the digest for nginx:stable-alpine (nginx 1.30.x) so CI and deploys stay reproducible.
FROM nginx:stable-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
RUN apk add --no-cache openssl \
    && rm -f /etc/nginx/conf.d/default.conf \
    && mkdir -p /etc/nginx/ssl /etc/nginx/conf.d/sites
COPY docker/nginx/nginx.conf /etc/nginx/nginx.conf
COPY docker/nginx/default.conf /etc/nginx/conf.d/sites/default.conf
COPY www /usr/share/nginx/html
COPY projects/botz.ai /usr/share/nginx/html/projects/botz.ai
COPY --from=nginx-config /build/nginx-conf /etc/nginx/conf.d/sites
COPY docker/nginx-entrypoint.sh /usr/local/bin/zoto-nginx-entrypoint.sh
RUN chmod +x /usr/local/bin/zoto-nginx-entrypoint.sh
ENTRYPOINT ["/usr/local/bin/zoto-nginx-entrypoint.sh"]
