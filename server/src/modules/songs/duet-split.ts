// TVLab 本地新增（2026-11-09）：把单轨歌在播放前、只在内存里拆成 P1 / P2 两轨（不改谱文件）。
// - 'line'  一人一句：按歌词行交替
// - 'block' 一人一段：行间停顿 > 2 秒（或段落过长）就换人
// - refrain：歌词重复出现的连续行 = 副歌，两人都唱（两轨里各放一份）
// 打分：每个人只按自己那一轨的音符算分（引擎本来就按「自己轨道的满分」归一化到 10000），
// 所以「按各自该唱的句数归一化」是天然成立的。
import { NotesSection, Song, SongTrack } from '~/interfaces';
import clearString from '~/modules/utils/clear-string';

import { generatePlayerChangesForTrack } from './utils/generate-player-changes';
import getSongBeatLength from './utils/get-song-beat-length';
import isNotesSection from './utils/is-notes-section';
import { getFirstNoteStartFromSections, getLastNoteEnd } from './utils/notes-selectors';

export type DuetSplitMode = 'line' | 'block';
export type Owner = 'p1' | 'p2' | 'both';

export interface DuetSplitOptions {
  mode: DuetSplitMode;
  /** 副歌一起唱（歌词重复的连续行两人都唱） */
  refrain?: boolean;
  /** 一人一段：行间停顿超过这么多毫秒就算新的一段，默认 2000 */
  blockGapMs?: number;
  /** 一人一段：一段最多几行（LRC 造的谱行与行首尾相接，没有停顿，靠这个切段），默认 4 */
  maxLinesPerBlock?: number;
}

const normText = (s: NotesSection) => clearString(s.notes.map((n) => n.lyrics).join(''));

/** 标出哪些行属于「副歌」：歌词重复出现，且连续 ≥ 2 行（或单行足够长）。 */
export function detectRefrainLines(texts: string[]): boolean[] {
  const counts = new Map<string, number>();
  texts.forEach((t) => t.length >= 2 && counts.set(t, (counts.get(t) ?? 0) + 1));
  const repeated = texts.map((t) => t.length >= 2 && (counts.get(t) ?? 0) >= 2);
  const result = repeated.map(() => false);
  let i = 0;
  while (i < repeated.length) {
    if (!repeated[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < repeated.length && repeated[j]) j++;
    // 连续 ≥2 行，或单行 ≥8 个字符（太短的「Oh oh」之类不算副歌）
    if (j - i >= 2 || texts[i].length >= 8) for (let k = i; k < j; k++) result[k] = true;
    i = j;
  }
  return result;
}

/** 把 n 行均匀切成每段 ≤ max 行（避免最后剩 1 行）。返回每段长度。 */
function balancedChunks(n: number, max: number): number[] {
  const parts = Math.ceil(n / max);
  const base = Math.floor(n / parts);
  const extra = n % parts;
  return Array.from({ length: parts }, (_, i) => base + (i < extra ? 1 : 0));
}

/**
 * 给每一行分配歌手（纯函数，单测主要测这个）。
 * sections 必须是按时间排好的歌词行；beatLengthMs 用来把「拍」换算成毫秒。
 */
export function assignOwners(sections: NotesSection[], beatLengthMs: number, opts: DuetSplitOptions): Owner[] {
  const n = sections.length;
  const refrain = opts.refrain ? detectRefrainLines(sections.map(normText)) : sections.map(() => false);
  const owners: Owner[] = new Array(n).fill('p1');

  if (opts.mode === 'line') {
    // 副歌行两人都唱，不占用交替顺序；其余行 P1、P2 轮流
    let turn = 0;
    sections.forEach((_, i) => {
      if (refrain[i]) owners[i] = 'both';
      else owners[i] = turn++ % 2 === 0 ? 'p1' : 'p2';
    });
    return owners;
  }

  // 一人一段：先按「停顿 > blockGapMs / 副歌状态变化」切成大段，再把过长的段均匀切碎
  const gapMs = opts.blockGapMs ?? 2000;
  const maxLines = opts.maxLinesPerBlock ?? 4;
  const blocks: Array<{ from: number; to: number; refrain: boolean }> = [];
  let from = 0;
  for (let i = 1; i <= n; i++) {
    const boundary =
      i === n ||
      refrain[i] !== refrain[i - 1] ||
      (getFirstNoteStartFromSections([sections[i]]) - getLastNoteEnd(sections[i - 1])) * beatLengthMs > gapMs;
    if (!boundary) continue;
    if (refrain[from]) {
      blocks.push({ from, to: i, refrain: true });
    } else {
      let start = from;
      for (const len of balancedChunks(i - from, maxLines)) {
        blocks.push({ from: start, to: start + len, refrain: false });
        start += len;
      }
    }
    from = i;
  }
  let turn = 0;
  for (const b of blocks) {
    const who: Owner = b.refrain ? 'both' : turn++ % 2 === 0 ? 'p1' : 'p2';
    for (let i = b.from; i < b.to; i++) owners[i] = who;
  }
  return owners;
}

/** 按歌手把歌词行分成两条轨道；返回 null 表示这首歌太短（< 2 行）没法对唱。 */
export function splitSongToDuet(song: Song, opts: DuetSplitOptions): Song | null {
  const sections = (song.tracks[0]?.sections ?? []).filter(isNotesSection);
  if (sections.length < 2) return null;
  const owners = assignOwners(sections, getSongBeatLength(song), opts);
  const p1 = sections.filter((_, i) => owners[i] !== 'p2');
  const p2 = sections.filter((_, i) => owners[i] !== 'p1');
  // 极端情况（全是副歌 / 只有一个人有句子）：另一个人没有句子，没法打分，放弃拆分
  if (!p1.length || !p2.length) return null;
  const mk = (sectionsOfTrack: NotesSection[], name: string): SongTrack => {
    const track: SongTrack = { name, sections: sectionsOfTrack, changes: [] };
    track.changes = generatePlayerChangesForTrack(track, song);
    return track;
  };
  return {
    ...song,
    tracks: [mk(p1, 'P1'), mk(p2, 'P2')],
    // 只有 2 个玩家时引擎不会用 mergedTrack；保留原整轨，万一回落成独唱也能唱
    mergedTrack: song.tracks[0],
  };
}

/** 每一行该谁唱，供歌词标签用（P1 / P2 / 合唱）；从处理后的两轨反推。 */
export function ownerOfSection(track0: SongTrack, track1: SongTrack, start: number): Owner | null {
  const a = track0.sections.some((s) => s.start === start);
  const b = track1.sections.some((s) => s.start === start);
  return a && b ? 'both' : a ? 'p1' : b ? 'p2' : null;
}
