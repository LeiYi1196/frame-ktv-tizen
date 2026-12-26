#!/bin/sh
# 整理歌谱 → 假 SFU（手机麦克风 WebRTC 中转，3480）和伴奏服务（3011）放后台 → 前台跑网页和房间服务（3010）
set -e
mkdir -p songs && pnpm exec tsx scripts/prepare-songs.ts songs build/client/songs
FAKE_SFU_PORT=3480 node tests/fake-sfu/server.mts &
node stems-server.mjs &
exec pnpm exec vite preview --host 0.0.0.0 --port 3010 --strictPort
