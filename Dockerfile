# ComfyStudio on dsh as one container: the checkout with its dependencies and built browser bundles.
# How to run it behind a reverse proxy: docs/ARCHITECTURE.md "접속과 배포".
#
#   docker build -t comfy-studio .
#   docker run --rm -p 127.0.0.1:3080:3080 -v comfy-studio-data:/data comfy-studio \
#     --trusted-host studio.example.com --public-url https://studio.example.com/
#
# Everything that must outlive the container is under /data: the dsh home (settings, credentials,
# sessions, the cookie secret) and the project folders. The image itself holds no state.

FROM node:24.22.3-bookworm-slim

# ffmpeg and ffprobe: asset sizes, thumbnails, media inspection. tini: signals and reaping as PID 1.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates ffmpeg tini \
  && rm -rf /var/lib/apt/lists/*

# dsh links our bundle into the profile with pnpm when the container starts, as the container's
# user, so pnpm is installed for every user (corepack would fetch it again per user).
RUN npm install --global pnpm@10.34.8 && npm cache clean --force

WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

# HOME is where pnpm keeps its own files when it links the bundle; it must be writable.
# CS_SERVE_HOST: dsh refuses to listen on every address, so the start script finds the container's
# own one. `auto` fits a container on one network; on several, set `toward:<the proxy's host name>`
# (scripts/serve-host.ts).
ENV DSH_HOME=/data/dsh-home \
    CS_PROJECTS_FOLDER=/data/projects \
    HOME=/data/user \
    CS_SERVE_HOST=auto
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3080

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD ["node", "scripts/health.ts", "3080"]

# The proxy reaches dsh over the container network, on the address CS_SERVE_HOST finds. Publish the
# port to the proxy only. Arguments after the image name go to dsh (`--trusted-host`, `--public-url`).
ENTRYPOINT ["tini", "--", "node", "scripts/dsh.ts", "serve", "--port", "3080"]
