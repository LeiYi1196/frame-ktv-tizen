// TVLab：歌单专辑封面（2026-11-09）
// 封面是 NAS 音乐文件的内嵌图缩成 ≤320px 的 jpg，和伴奏音轨放同一处：/stems/<songId>.cover.jpg。
// 有哪些歌有封面见 /stems/covers.json（{ "<songId>": { "v": 内容哈希 } }）；没有的歌（内置约 7000 首）调用方退回原来的渐变色块。
// 脚本：pipeline/covers.py。索引只加载一次，列表组件用 useCoverUrl(songId) 读。
import { useEffect, useState } from 'react';

type CoverIndex = Record<string, { v?: string }>;
let cache: CoverIndex | null = null;
let promise: Promise<CoverIndex> | null = null;

const load = () => {
  promise ??= fetch('/stems/covers.json')
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then((d: CoverIndex) => (cache = d && typeof d === 'object' ? d : {}));
  return promise;
};

const urlOf = (songId: string, idx: CoverIndex) => {
  const e = idx[songId];
  return e ? `/stems/${encodeURIComponent(songId)}.cover.jpg${e.v ? `?v=${e.v}` : ''}` : null;
};

/** 返回封面地址；没有封面（或索引还没加载完）返回 null */
export function useCoverUrl(songId?: string): string | null {
  const [idx, setIdx] = useState<CoverIndex | null>(cache);
  useEffect(() => {
    if (!cache) void load().then(setIdx);
  }, []);
  return songId && idx ? urlOf(songId, idx) : null;
}
