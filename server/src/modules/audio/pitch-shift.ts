// TVLab：升降调状态（只管「现在是几个半音」和「每首歌记住的调」，不碰音频）。
// 音频处理在 pitch-shifter.ts，由 stems.ts 的 StemEngine 订阅本模块；打分在 calc-distance.tsx 读 getEffectiveShift()。
// 只有「有伴奏音轨、且音轨正在播」的歌才能变调：走 YouTube 原声的歌（跨域 iframe 拿不到音频）有效调恒为 0，打分不受影响。

import { useSyncExternalStore } from 'react';

import { pitchUsable } from '~/modules/audio/pitch-shifter';

export const PITCH_MIN = -6;
export const PITCH_MAX = 6;
const SONG_KEY = 'tvlab-pitch:'; // localStorage：每首歌上次的调（电视端）

const clamp = (n: number) => Math.max(PITCH_MIN, Math.min(PITCH_MAX, Math.round(Number.isFinite(n) ? n : 0)));

/** 显示用：+2 / -3 / 0 */
export const formatShift = (n: number) => (n > 0 ? `+${n}` : `${n}`);

// ---------- 每首歌记住的调 ----------
export const getSongShift = (songId?: string): number => {
  if (!songId) return 0;
  try {
    return clamp(Number(localStorage.getItem(SONG_KEY + songId) ?? 0));
  } catch {
    return 0;
  }
};
export const rememberSongShift = (songId: string | undefined, n: number) => {
  if (!songId) return;
  try {
    if (n === 0) localStorage.removeItem(SONG_KEY + songId);
    else localStorage.setItem(SONG_KEY + songId, String(clamp(n)));
  } catch {
    /* 隐私模式等写不进去就算了 */
  }
};

// ---------- 当前播放的调 ----------
let shift = 0;
let songId: string | undefined;
let active = false; // 音轨播放器在不在，并且这台设备能变调（= 这首歌能不能变调）
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** 当前设定的调（即使这首歌不能变调也有值，界面置灰用） */
export const getPitchShift = () => shift;
/** 实际生效的调：没有音轨 / 音轨失败时恒为 0（打分、音频都只看这个） */
export const getEffectiveShift = () => (active ? shift : 0);
export const isPitchAvailable = () => active;
export const subscribePitchShift = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** 音轨播放器挂载 / 卸载时调用：挂载时读出这首歌记住的调 */
export function attachPitchSong(id: string | undefined) {
  songId = id;
  shift = getSongShift(id);
  active = pitchUsable();
  emit();
}
export function detachPitchSong() {
  active = false;
  shift = 0;
  songId = undefined;
  emit();
}

/** 设定调（调了立刻生效，并记住） */
export function setPitchShift(n: number) {
  const v = clamp(n);
  if (v === shift) return;
  shift = v;
  rememberSongShift(songId, v);
  emit();
}
export const stepPitchShift = (d: number) => setPitchShift(shift + d);

/** React 用（用 useSyncExternalStore：项目开了 React Compiler，手写 useState + 读模块变量会被缓存成不更新） */
export function usePitchShift() {
  const shift = useSyncExternalStore(subscribePitchShift, getPitchShift);
  const available = useSyncExternalStore(subscribePitchShift, isPitchAvailable);
  return { shift, available };
}
