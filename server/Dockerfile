# AllKaraoke（TVLab 改版）生产镜像：构建静态资源 + Worker，运行时 vite preview（workerd 跑房间服务）+ 假 SFU
FROM node:24-slim
# 录音合成用（recordings.mjs）
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
RUN npm i -g pnpm@12.3.4
WORKDIR /app
ENV HUSKY=0 CI=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# 构建时把 Worker 的 Realtime 指向同容器里的假 SFU（家里不用 Cloudflare 账号）
ENV E2E_FAKE_SFU_URL=http://127.0.0.1:3480/v1
RUN FAST_BUILD=1 pnpm exec vite build
EXPOSE 3010
CMD ["sh", "/app/start.sh"]
