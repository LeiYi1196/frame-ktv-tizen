// 唱过 / 最好成绩 / 收藏：数据在 NAS（nas/ktv-records.mjs）。
// 请求失败一律静默当作没有记录，不影响唱歌和点歌。
import { useSyncExternalStore } from 'react';

export interface SongRecord {
  n: number;
  at: number;
  best: Record<string, number>;
}
export interface SingRecords {
  songs: Record<string, SongRecord>;
  favs: Record<string, string[]>;
}

const URL_BASE = '/stems/ktv-records';
let data: SingRecords = { songs: {}, favs: {} };
const listeners = new Set<() => void>();
const update = (next: SingRecords) => {
  data = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useSingRecords = () => useSyncExternalStore(subscribe, () => data);

const post = async (path: string, body: unknown) => {
  const res = await fetch(`${URL_BASE}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
};

export async function loadSingRecords() {
  try {
    const res = await fetch(URL_BASE, { cache: 'no-store' });
    if (!res.ok) return;
    const next = (await res.json()) as SingRecords;
    if (next?.songs && next?.favs) update(next);
  } catch {
    /* 没有记录就算了 */
  }
}

/** 记一次「唱过」，返回拿到新最好成绩的名字 */
export async function postSung(songId: string, scores: { name: string; stars: number }[]): Promise<string[]> {
  try {
    const { newBest } = await post('sung', { songId, scores });
    void loadSingRecords();
    return newBest ?? [];
  } catch {
    return [];
  }
}

export const favsOf = (records: SingRecords, name: string): string[] => (Object.hasOwn(records.favs, name) ? records.favs[name] : []);

const applyFav = (name: string, songId: string, on: boolean) => {
  const rest = favsOf(data, name).filter((id) => id !== songId);
  update({ ...data, favs: { ...data.favs, [name]: on ? [songId, ...rest] : rest } });
};

/** 先改本地让心形立刻变，请求失败再改回去 */
export async function toggleFav(name: string, songId: string) {
  const on = !favsOf(data, name).includes(songId);
  applyFav(name, songId, on);
  try {
    await post('fav', { name, songId, on });
  } catch {
    applyFav(name, songId, !on);
  }
}

/** 这首歌最好的那个人 */
export function bestOf(record: SongRecord | undefined): { name: string; stars: number } | null {
  let best: { name: string; stars: number } | null = null;
  for (const [name, stars] of Object.entries(record?.best ?? {})) if (!best || stars > best.stars) best = { name, stars };
  return best;
}
