#   docker build -t ripple .
#   docker run -p 3100:3100 -v ripple-data:/data --env-file .env.local ripple
FROM node:22-slim
# ffmpeg lays music under videos, trims them and reads their length.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Type checking runs in CI; skipping it here lets the build fit on a 1 GB server.
RUN SKIP_TYPECHECK=1 npm run build
ENV NODE_ENV=production HUB_DATA_DIR=/data
# The database lives here. Mount a persistent disk at /data or it is lost on redeploy.
VOLUME /data
EXPOSE 3100
CMD ["sh", "-c", "npx next start -p ${PORT:-3100}"]
