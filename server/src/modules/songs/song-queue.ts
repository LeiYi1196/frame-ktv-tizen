// TVLab 本地新增（2026-11-09）：点歌队列。电视端是房间权威状态，只存内存（刷新 / 重启即清空）。
// 手机经 RPC（serverHandlers.queue.*）改队列；电视遥控器直接调本模块（actor = TV_ACTOR，权限最大）。
// 队列变化后由电视首页把 { items, hostId } 发布到 'song-queue' 频道，所有手机实时一致。
import { useEffect, useState } from 'react';

import { PITCH_MAX, PITCH_MIN } from '~/modules/audio/pitch-shift';
import RemoteMicManager from '~/modules/remote-mic/remote-mic-manager';
import type { SingPlan } from '~/modules/songs/sing-mode';

export interface QueueItem {
  qid: string; // 队列项唯一 id（同一首歌理论上只会出现一次，但用 qid 更稳）
  songId: string;
  title: string;
  artist: string;
  byId: string; // 点歌手机的 mic id；电视遥控器点的是 TV_ACTOR
  byName: string;
  at: number; // 点歌时间戳
  shift?: number; // 升降调（半音，±6）：新点歌曲默认原调，手机队列里可改；轮到这首时按它播
  plan?: SingPlan; // 开唱模式 + 人员（没有 = 老路径：所有已连接手机一起唱）
}

export interface QueueSnapshot {
  items: QueueItem[];
  hostId: string | null; // 房主手机（第一个连上的手机）的 mic id
}

export const TV_ACTOR = 'tv';
export const QUEUE_MAX = 50;

let items: QueueItem[] = [];
let hostId: string | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** 房主 = 第一个确认加入的手机；房主断开后顺延给当前最早连上的手机（粘性：只在失效时重选）。 */
export function getHostId(): string | null {
  const mics = RemoteMicManager.getRemoteMics();
  if (!hostId || !mics.some((m) => m.id === hostId)) hostId = mics[0]?.id ?? null;
  return hostId;
}

// 新一场清空所有待唱；仅电视端的结束房间动作调用。
export function clearQueue() { items = []; emit(); }
export const getItems = () => items;
export const getSnapshot = (): QueueSnapshot => ({ items, hostId: getHostId() });

// 权限：电视和房主能改所有人的；其余人只能改自己点的
export const canEdit = (item: QueueItem, actor: string) =>
  actor === TV_ACTOR || actor === getHostId() || item.byId === actor;

export function addSong(song: { id: string; title: string; artist: string }, byId: string, byName: string, plan?: SingPlan) {
  if (items.length >= QUEUE_MAX) throw new Error('队列已满');
  if (items.some((i) => i.songId === song.id)) throw new Error('这首歌已在队列里');
  const item: QueueItem = {
    qid: `${Date.now().toString(36)}-${++seq}`,
    songId: song.id,
    title: String(song.title).slice(0, 120),
    artist: String(song.artist).slice(0, 120),
    byId,
    byName: byName.slice(0, 30),
    at: Date.now(),
    shift: 0,
    plan,
  };
  items = [...items, item];
  emit();
  return item;
}

function mutate(qid: string, actor: string, fn: (list: QueueItem[], index: number) => QueueItem[]) {
  const index = items.findIndex((i) => i.qid === qid);
  if (index < 0) return false; // 已被别人删掉 / 已开始播放，忽略
  if (!canEdit(items[index], actor)) throw new Error('只能改自己点的歌');
  items = fn([...items], index);
  emit();
  return true;
}

/** 改这一项的调（delta = ±1，限 ±6） */
export const shiftItemPitch = (qid: string, delta: number, actor: string) =>
  mutate(qid, actor, (l, i) => {
    l[i] = { ...l[i], shift: Math.max(PITCH_MIN, Math.min(PITCH_MAX, (l[i].shift ?? 0) + (delta < 0 ? -1 : 1))) };
    return l;
  });

export const removeSong = (qid: string, actor: string) => mutate(qid, actor, (l, i) => (l.splice(i, 1), l));

/** 顶歌：置顶到下一首（队首） */
export const topSong = (qid: string, actor: string) =>
  mutate(qid, actor, (l, i) => {
    const [it] = l.splice(i, 1);
    return [it, ...l];
  });

/** 上移 / 下移一位（delta = -1 / +1） */
export const moveSong = (qid: string, delta: number, actor: string) =>
  mutate(qid, actor, (l, i) => {
    const j = Math.max(0, Math.min(l.length - 1, i + delta));
    const [it] = l.splice(i, 1);
    l.splice(j, 0, it);
    return l;
  });

/** 取出队首（开始播放时调用） */
export function shiftSong(): QueueItem | undefined {
  const [first, ...rest] = items;
  if (!first) return undefined;
  items = rest;
  emit();
  return first;
}

/** 按 qid 取出指定一首（遥控器「立即播放」） */
export function takeSong(qid: string): QueueItem | undefined {
  const it = items.find((i) => i.qid === qid);
  if (it) {
    items = items.filter((i) => i.qid !== qid);
    emit();
  }
  return it;
}

export function useQueueItems() {
  const [, setN] = useState(0);
  useEffect(() => {
    const l = () => setN((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return items;
}
