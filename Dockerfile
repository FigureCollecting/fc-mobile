# syntax=docker/dockerfile:1
# fc-mobile-web: the production build on nginx, run as the unprivileged nginx user.
#   docker build --secret id=node_auth_token,env=NODE_AUTH_TOKEN -t fc-mobile-web .
# Runs as uid 101 on :8080 with a read-only root; mount a writable /tmp
# (pid file, temp paths, and the HOLDING switch). Base images are pinned by digest; the runtime
# stage takes Alpine's package fixes at build time (apk upgrade).

FROM node:24.21.0-alpine3.24@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
# The token only exists for this RUN; it never lands in a layer.
RUN --mount=type=secret,id=node_auth_token \
    NODE_AUTH_TOKEN="$(cat /run/secrets/node_auth_token)" npm ci --ignore-scripts
COPY . .
ARG VITE_BUILD_ID=dev
ENV VITE_BUILD_ID=${VITE_BUILD_ID}
RUN npm run build
# The build's hidden source maps leave dist for /app/maps: the image serves none (the sourcemaps target exports them).
RUN mkdir /app/maps && find dist -name '*.map' -exec mv {} /app/maps/ \; && test -z "$(find dist -name '*.map')"

# `docker build --target sourcemaps --output type=local,dest=<dir>`: the maps alone (CI uploads them per build id).
FROM scratch AS sourcemaps
COPY --from=build /app/maps /

# VERSION-SKEW: the previous published image, so a page still on it keeps its lazy chunks after a deploy. Empty unless
# replaced: --build-context fc-prev=docker-image://ghcr.io/figurecollecting/fc-mobile-web@sha256:<digest>.
FROM scratch AS fc-prev

# After vite build, so the carried files are only served: they never enter sw.js's precache or index.html. A same-name
# file with other bytes fails the build. FC_CARRY_BUILDS=0 drops every older file (for example after a security fix)
# and does not read the previous image at all, so it also gets past a broken one. CI: set the repository variable
# FC_CARRY_BUILDS to 0 (web-image.yml passes it on as digits only), let one publish run, then delete the variable;
# the next image carries only from the one built with 0.
FROM build AS carry
ARG FC_CARRY_BUILDS=20
RUN --mount=type=bind,from=fc-prev,target=/prev \
    node deploy/carryAssets.ts /prev dist "${VITE_BUILD_ID}" "${FC_CARRY_BUILDS}" /app/asset-history.tsv

# The official image (nginx.org lists 1.30.7+ as fixed for CVE-2026-121810 and eight more; no
# nginx-unprivileged 1.30.7 exists yet), run as its nginx user (uid 101) with
# deploy/nginx/nginx.conf in place of the stock one (no user directive, pid and temp paths in /tmp).
FROM nginx:1.30.7-alpine-slim@sha256:8c950211a641ec5b23f265450517001f6bcca533666120ebe36cb4cff3d00a55 AS web
ARG VITE_BUILD_ID=dev
LABEL org.opencontainers.image.title="fc-mobile-web" \
      org.opencontainers.image.description="FigureCollecting PWA: static build on nginx, run as uid 101" \
      org.opencontainers.image.source="https://github.com/FigureCollecting/fc-mobile" \
      org.opencontainers.image.version="${VITE_BUILD_ID}"
# Alpine's security fixes that the pinned base predates (pcre2 10.49-r0 for CVE-2026-103111).
USER root
RUN apk upgrade --no-cache
# Root-owned and read-only to the nginx user: the server can serve, not modify.
COPY --chown=root:root --chmod=0644 deploy/nginx/nginx.conf /etc/nginx/nginx.conf
COPY --chown=root:root --chmod=0644 deploy/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=carry --chown=root:root /app/dist /usr/share/nginx/html
# Which build each /assets file came from, for the next build's carry stage; outside the web root, never served.
COPY --from=carry --chown=root:root --chmod=0644 /app/asset-history.tsv /usr/share/nginx/asset-history.tsv
# R-1(b): HOLDING=1 serves the holding page instead of the app (deploy/nginx/40-fc-holding.sh).
COPY --chown=root:root --chmod=0644 deploy/nginx/holding.html /usr/share/nginx/html/holding.html
COPY --chown=root:root --chmod=0755 deploy/nginx/40-fc-holding.sh /docker-entrypoint.d/40-fc-holding.sh
ENV HOLDING=0
# SIGN_OUT_EVERYWHERE=1 lets the app offer it (deploy/nginx/45-fc-features.sh).
COPY --chown=root:root --chmod=0755 deploy/nginx/45-fc-features.sh /docker-entrypoint.d/45-fc-features.sh
ENV SIGN_OUT_EVERYWHERE=0
# PICTURE_SIZES=1 lets the app ask for photos by size (the same script).
ENV PICTURE_SIZES=0
USER 101
EXPOSE 8080
